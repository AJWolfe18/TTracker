import { createRoot } from 'react-dom/client';
import './admin.css';
import { ToastProvider } from './shared/toast.jsx';
import { AdminDashboard } from './AdminDashboard.jsx';

createRoot(document.getElementById('root')).render(
    <ToastProvider>
        <AdminDashboard />
    </ToastProvider>
);
