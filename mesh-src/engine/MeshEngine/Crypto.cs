using System.Security.Cryptography;
using System.Text;

namespace MeshEngine.Crypto;

/// <summary>ECDH P-256 key agreement. Only the public key ever crosses the wire.</summary>
public sealed class KeyPair : IDisposable
{
    private readonly ECDiffieHellman _ecdh;

    public string PublicKeyBase64 { get; }

    public KeyPair()
    {
        _ecdh = ECDiffieHellman.Create(ECCurve.NamedCurves.nistP256);
        PublicKeyBase64 = Convert.ToBase64String(_ecdh.PublicKey.ExportSubjectPublicKeyInfo());
    }

    public byte[] DeriveSharedSecret(string peerPublicKeyBase64)
    {
        using var peer = ECDiffieHellman.Create();
        var bytes = Convert.FromBase64String(peerPublicKeyBase64);
        peer.ImportSubjectPublicKeyInfo(bytes, out _);
        // The raw agreement (the x coordinate) is what WebCrypto's deriveBits returns. DeriveKeyMaterial
        // would run it through the default SHA-256 KDF and no browser peer could ever decrypt a frame.
        return _ecdh.DeriveRawSecretAgreement(peer.PublicKey);
    }

    public void Dispose() => _ecdh.Dispose();
}

/// <summary>
/// End-to-end frame protection: ECDH(P-256) -> HKDF-SHA256 -> AES-256-GCM.
/// Keys are directional (host->guest / guest->host) so the two peers never reuse a nonce
/// with the same key, and every frame carries its own counter in the authenticated header.
/// The room code (including its secret half, which never reaches the Worker) is the HKDF salt.
/// </summary>
public sealed class MeshCrypto : IDisposable
{
    private const int NonceSize = 12;
    private const int TagSize = 16;
    private const int CounterSize = 8;

    private readonly AesGcm _send;
    private readonly AesGcm _receive;
    private readonly byte[] _sendSalt;
    private readonly byte[] _receiveSalt;
    private readonly object _gate = new();
    private readonly object _sendGate = new();
    private readonly object _receiveGate = new();
    private readonly HashSet<ulong> _seen = new();
    private ulong _highest;

    public string Suite => "ECDH-P256+HKDF-SHA256+AES-256-GCM";

    private MeshCrypto(byte[] sendKey, byte[] sendSalt, byte[] receiveKey, byte[] receiveSalt)
    {
        _send = new AesGcm(sendKey, TagSize);
        _receive = new AesGcm(receiveKey, TagSize);
        _sendSalt = sendSalt;
        _receiveSalt = receiveSalt;
    }

    public static MeshCrypto Create(byte[] sharedSecret, string roomCode, bool isHost)
    {
        var salt = Encoding.UTF8.GetBytes("mesh-v1|" + roomCode);
        var hostToGuestKey = Derive(sharedSecret, salt, "mesh/v1/aead/host->guest", 32);
        var guestToHostKey = Derive(sharedSecret, salt, "mesh/v1/aead/guest->host", 32);
        var hostToGuestSalt = Derive(sharedSecret, salt, "mesh/v1/nonce/host->guest", NonceSize);
        var guestToHostSalt = Derive(sharedSecret, salt, "mesh/v1/nonce/guest->host", NonceSize);

        return isHost
            ? new MeshCrypto(hostToGuestKey, hostToGuestSalt, guestToHostKey, guestToHostSalt)
            : new MeshCrypto(guestToHostKey, guestToHostSalt, hostToGuestKey, hostToGuestSalt);
    }

    private static byte[] Derive(byte[] ikm, byte[] salt, string info, int length) =>
        HKDF.DeriveKey(HashAlgorithmName.SHA256, ikm, length, salt, Encoding.UTF8.GetBytes(info));

    /// <summary>Seals a payload. Wire format: [counter 8B BE][ciphertext][tag 16B].</summary>
    public byte[] Seal(ulong counter, ReadOnlySpan<byte> plaintext)
    {
        var nonce = BuildNonce(_sendSalt, counter);
        var aad = CounterBytes(counter);
        var ciphertext = new byte[plaintext.Length];
        var tag = new byte[TagSize];

        // AesGcm instance members are not thread safe: voice, tunnel and keepalive all seal
        // concurrently, so the cipher is serialized.
        lock (_sendGate)
        {
            _send.Encrypt(nonce, plaintext, ciphertext, tag, aad);
        }

        var output = new byte[CounterSize + ciphertext.Length + TagSize];
        aad.CopyTo(output, 0);
        Buffer.BlockCopy(ciphertext, 0, output, CounterSize, ciphertext.Length);
        Buffer.BlockCopy(tag, 0, output, CounterSize + ciphertext.Length, TagSize);
        return output;
    }

    public bool TryOpen(byte[] frame, out ulong counter, out byte[] plaintext)
    {
        plaintext = Array.Empty<byte>();
        counter = 0;
        if (frame.Length < CounterSize + TagSize) return false;

        counter = ReadCounter(frame);
        if (!AcceptCounter(counter)) return false;

        var cipherLength = frame.Length - CounterSize - TagSize;
        var ciphertext = new byte[cipherLength];
        var tag = new byte[TagSize];
        Buffer.BlockCopy(frame, CounterSize, ciphertext, 0, cipherLength);
        Buffer.BlockCopy(frame, CounterSize + cipherLength, tag, 0, TagSize);

        var buffer = new byte[cipherLength];
        try
        {
            // the UDP and the relay receive loops can decrypt at the same time
            lock (_receiveGate)
            {
                _receive.Decrypt(BuildNonce(_receiveSalt, counter), ciphertext, tag, buffer, CounterBytes(counter));
            }
        }
        catch (CryptographicException)
        {
            return false;
        }

        plaintext = buffer;
        return true;
    }

    private bool AcceptCounter(ulong counter)
    {
        lock (_gate)
        {
            if (counter > _highest) _highest = counter;
            if (_seen.Contains(counter)) return false;
            if (_highest - counter > 256) return false;
            _seen.Add(counter);
            if (_seen.Count > 1024)
            {
                var stale = _seen.Where(c => _highest - c > 256).ToArray();
                foreach (var c in stale) _seen.Remove(c);
            }

            return true;
        }
    }

    private static byte[] BuildNonce(byte[] salt, ulong counter)
    {
        var nonce = new byte[NonceSize];
        var counterBytes = CounterBytes(counter);
        for (var i = 0; i < NonceSize; i++) nonce[i] = salt[i];
        for (var i = 0; i < CounterSize; i++) nonce[NonceSize - CounterSize + i] ^= counterBytes[i];
        return nonce;
    }

    private static byte[] CounterBytes(ulong counter)
    {
        var bytes = new byte[CounterSize];
        for (var i = 0; i < CounterSize; i++) bytes[CounterSize - 1 - i] = (byte)(counter >> (8 * i));
        return bytes;
    }

    private static ulong ReadCounter(byte[] frame)
    {
        ulong counter = 0;
        for (var i = 0; i < CounterSize; i++) counter = (counter << 8) | frame[i];
        return counter;
    }

    public void Dispose()
    {
        _send.Dispose();
        _receive.Dispose();
    }
}
