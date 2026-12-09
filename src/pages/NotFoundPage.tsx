import { Link } from 'react-router-dom';

export default function NotFoundPage() {
  return (
    <main className="mm-404-container">
      <div className="mm-404-aura" />
      <div className="mm-404-content">
        <div className="mm-404-icon-wrapper">
          <span className="material-symbols-outlined">explore_off</span>
        </div>
        <h1 className="mm-404-title">404</h1>
        <h2 className="mm-404-heading">Oops! Lost in Cyberspace</h2>
        <p className="mm-404-text">
          The page or batch you are looking for might have been moved, renamed, or is temporarily
          unavailable.
        </p>
        <div className="mm-404-actions">
          <Link to="/" className="mm-404-btn mm-404-btn-primary">
            <span className="material-symbols-outlined">home</span>
            <span>Back to Home</span>
          </Link>
          <Link to="/saved" className="mm-404-btn mm-404-btn-secondary">
            <span className="material-symbols-outlined">bookmark</span>
            <span>Saved Batches</span>
          </Link>
        </div>
      </div>
    </main>
  );
}
