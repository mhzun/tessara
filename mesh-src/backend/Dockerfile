FROM mcr.microsoft.com/dotnet/sdk:8.0 AS build
WORKDIR /src
ENV DOTNET_CLI_TELEMETRY_OPTOUT=1 \
    DOTNET_NOLOGO=1
COPY MeshSignal.csproj ./
RUN dotnet restore ./MeshSignal.csproj
COPY . ./
RUN dotnet publish ./MeshSignal.csproj -c Release -o /app/publish -m:1 /p:UseAppHost=false

FROM mcr.microsoft.com/dotnet/aspnet:8.0 AS runtime
WORKDIR /app
ENV ASPNETCORE_URLS=http://+:8080 \
    DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1
EXPOSE 8080
COPY --from=build /app/publish ./
ENTRYPOINT ["dotnet", "MeshSignal.dll"]
