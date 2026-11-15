import { BrowserRouter, Navigate, Route, Routes } from 'react-router'
import { ErrorBoundary } from './components/ErrorBoundary'
import GuestPage from './pages/GuestPage'
import HostPage from './pages/HostPage'

// Single-room mode: guests use the base URL, the host uses /host. Old per-room links redirect.
export default function App() {
  return (
    <ErrorBoundary>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<GuestPage />} />
          <Route path="/host" element={<HostPage />} />
          <Route path="/host/:code" element={<Navigate to="/host" replace />} />
          <Route path="/join/:code" element={<Navigate to="/" replace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </ErrorBoundary>
  )
}
