import { createRoot } from 'react-dom/client'

import App from './app/App'
import './styles.css'
import './mobile.css'

const container = document.getElementById('root')
if (!container) throw new Error('#root not found')

createRoot(container).render(<App />)
