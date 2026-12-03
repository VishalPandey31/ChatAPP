import React, { useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { Eye, EyeOff } from 'lucide-react';
import { useAuthStore } from '../store/authStore';

const Login = () => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [loadingMessage, setLoadingMessage] = useState('');
  const { login, user } = useAuthStore();
  const navigate = useNavigate();

  // Pre-warm: fire a health ping when this page mounts
  const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || 'http://localhost:5000';
  React.useEffect(() => {
    fetch(`${BACKEND_URL}/api/health`, { mode: 'cors', credentials: 'include' }).catch(() => {});
  }, []);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (isLoading) return;
    setError('');
    setIsLoading(true);
    setLoadingMessage('Authenticating...');

    // Render free-tier cold start takes up to ~50s.
    // 8 attempts with 3s base × 1.4x backoff = ~70s total coverage.
    let attempt = 0;
    const maxRetries = 8;
    let delay = 3000;

    while (attempt < maxRetries) {
      try {
        await login({ email, password });
        import('../store/projectStore').then(m => m.useProjectStore.getState().fetchProjects());
        navigate('/projects');
        return; // Success, exit
      } catch (err) {
        const isNetworkError = err.message === 'Failed to fetch' || err.message?.includes('NetworkError');
        if (isNetworkError) {
           attempt++;
           if (attempt >= maxRetries) {
             setError('Server is genuinely unreachable. Please check your connection or try again later.');
             break;
           }
           const secs = Math.ceil(delay / 1000);
           setLoadingMessage(`Server is waking up... (Attempt ${attempt}/${maxRetries} — retrying in ${secs}s)`);
           await new Promise(resolve => setTimeout(resolve, delay));
           delay = Math.floor(delay * 1.4);
        } else {
           setError(err.message || 'Login failed. Please check credentials.');
           break;
        }
      }
    }
    setIsLoading(false);
    setLoadingMessage('');
  };

  const isMismatchAlert = new URLSearchParams(window.location.search).get('alert') === 'mismatch';

  return (
    <div className="auth-container animate-fade-in">
      <div className="auth-box">
        <div className="auth-header">
          <h2>User Login</h2>
          <p>Login with credentials provided by your Administrator.</p>
        </div>

        {isMismatchAlert && (
          <div style={{
            backgroundColor: 'rgba(239, 68, 68, 0.15)',
            border: '1px solid rgba(239, 68, 68, 0.4)',
            color: '#f87171',
            padding: '12px 14px',
            borderRadius: '10px',
            marginBottom: '18px',
            fontSize: '13px',
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            textAlign: 'left'
          }}>
            <span style={{ fontSize: '20px' }}>🚨</span>
            <div>
              <div style={{ fontWeight: 'bold' }}>Face Mismatch / Anti-Snatch Alert</div>
              <div style={{ fontSize: '12px', opacity: 0.9 }}>Unauthorized face or unattended phone detected. Please log in again.</div>
            </div>
          </div>
        )}
        
        {error && <div style={{ color: 'var(--danger-color)', marginBottom: '16px', fontSize: '14px', textAlign: 'center' }}>{error}</div>}

        <form onSubmit={handleSubmit}>
          <input 
            type="email" 
            className="input-field" 
            placeholder="Email Address"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            autoComplete="email"
          />
          <div style={{ position: 'relative', marginBottom: '16px' }}>
            <input 
              type={showPassword ? 'text' : 'password'} 
              className="input-field" 
              placeholder="Password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              autoComplete="current-password"
              style={{ paddingRight: '42px', marginBottom: 0 }}
            />
            <button
              type="button"
              onClick={() => setShowPassword(v => !v)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              style={{ position: 'absolute', right: '12px', top: '50%', transform: 'translateY(-50%)', background: 'transparent', border: 'none', color: '#94A3B8', cursor: 'pointer', display: 'flex', alignItems: 'center', padding: '4px' }}
            >
              {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
          </div>
          <button type="submit" className="btn" style={{ width: '100%', opacity: isLoading ? 0.7 : 1, cursor: isLoading ? 'not-allowed' : 'pointer' }} disabled={isLoading}>
            {isLoading ? loadingMessage : 'Login'}
          </button>
        </form>

        <div className="auth-links" style={{ display: 'flex', gap: '12px', justifyContent: 'center' }}>
          <Link to="/login" className="auth-link">Login as User</Link>
          <Link to="/admin/login" className="auth-link">Login as Admin</Link>
          <Link to="/admin/register" className="auth-link">Register as Admin</Link>
        </div>
      </div>
    </div>
  );
};

export default Login;
