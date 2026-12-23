// Environment detection
export function getEnvironment() {
    const url = window.SUPABASE_URL || '';
    if (url.includes('wnrjrywpcadwutfykflu')) {
        return { name: 'Test', isProd: false, label: 'Test Admin Dashboard' };
    }
    if (url.includes('osjbulmltfpcoldydexg')) {
        return { name: 'PROD', isProd: true, label: 'PROD Admin Dashboard' };
    }
    return { name: 'Unknown', isProd: false, label: 'Admin Dashboard' };
}

// Session storage key for admin password
export const AUTH_STORAGE_KEY = 'admin_password';
