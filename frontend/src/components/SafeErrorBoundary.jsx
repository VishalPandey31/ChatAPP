import React from 'react';

class SafeErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, errorInfo) {
    console.error('[SafeErrorBoundary] Caught UI error:', error, errorInfo);
  }

  componentDidUpdate(prevProps) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false, error: null });
    }
  }

  render() {
    if (this.state.hasError) {
      if (typeof this.props.fallback === 'function') {
        return this.props.fallback({
          error: this.state.error,
          reset: () => this.setState({ hasError: false, error: null }),
        });
      }
      if (this.props.fallback !== undefined) {
        return this.props.fallback;
      }
      return (
        <div style={{ padding: '16px', backgroundColor: '#111827', color: '#F8FAFC', borderRadius: '12px', border: '1px solid #334155', textAlign: 'center', fontSize: '13px' }}>
          <p style={{ margin: '0 0 10px 0', color: '#94A3B8' }}>Something went wrong opening this panel.</p>
          <button
            type="button"
            onClick={() => {
              this.setState({ hasError: false, error: null });
              this.props.onClose?.();
            }}
            style={{ padding: '6px 14px', borderRadius: '8px', border: 'none', backgroundColor: '#2563EB', color: '#fff', cursor: 'pointer', fontWeight: '600' }}
          >
            Close
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}

export default SafeErrorBoundary;
