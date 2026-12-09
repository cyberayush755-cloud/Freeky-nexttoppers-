import { useEffect, useState, type MouseEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { Batch } from '../types.ts';
import {
  FREEKY_STUDY_BANNER_URL,
  formatShortDate,
  getSavedBatches,
  resolveBatchBannerUrl,
  setSavedBatchesStorage,
} from '../utils/format.ts';

export default function SavedPage() {
  const navigate = useNavigate();
  const [savedBatches, setSavedBatches] = useState<Batch[]>(getSavedBatches);

  useEffect(() => {
    setSavedBatchesStorage(savedBatches);
  }, [savedBatches]);

  const removeBatch = (id: string, e: MouseEvent) => {
    e.stopPropagation();
    setSavedBatches((prev) => prev.filter((b) => String(b.id) !== String(id)));
  };

  const openBatch = (batch: Batch) => {
    localStorage.setItem('selectedBatch', JSON.stringify({ id: batch.id, name: batch.title }));
    navigate(`/subjects?batchid=${encodeURIComponent(batch.id)}`);
  };

  return (
    <main className="mm-home-page">
      <div className="mm-page-header">
        <h2 className="mm-page-title">Saved Batches ({savedBatches.length})</h2>
        <p className="mm-page-subtitle">
          Your bookmarked courses saved locally in browser storage for quick access.
        </p>
      </div>

      {savedBatches.length > 0 ? (
        <section className="mm-batch-grid">
          {savedBatches.map((batch) => (
            <article
              key={batch.id}
              className="mm-batch-card"
              onClick={() => openBatch(batch)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  openBatch(batch);
                }
              }}
            >
              {(() => {
                const batchImage = resolveBatchBannerUrl(batch.image);
                const isPromoBanner = batchImage === FREEKY_STUDY_BANNER_URL;
                return (
                  <div className={`mm-batch-image-wrapper ${isPromoBanner ? 'mm-promo-banner-wrapper' : ''}`}>
                    <img
                      src={batchImage}
                      alt={batch.title}
                      className={`mm-batch-image ${isPromoBanner ? 'mm-promo-banner-image' : ''}`}
                      loading="lazy"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      onError={(e) => {
                        e.currentTarget.onerror = null;
                        e.currentTarget.src = '/noimage.png';
                      }}
                    />
                    <span className="mm-batch-free">{batch.discountPrice || batch.price || 'FREE'}</span>
                    <button
                      type="button"
                      className="mm-batch-favorite mm-batch-favorite-active"
                      onClick={(e) => removeBatch(batch.id, e)}
                      aria-label="Remove from saved"
                    >
                      <span className="material-symbols-outlined">favorite</span>
                    </button>
                  </div>
                );
              })()}
              <div className="mm-batch-content">
                <h3>{batch.title}</h3>
                {batch.description && <p className="mm-batch-desc-snippet">{batch.description}</p>}
                <div className="mm-batch-dates">
                  Starts: {formatShortDate(batch.startDate) || 'TBA'}
                  <span>•</span>
                  Ends: {formatShortDate(batch.endDate) || 'TBA'}
                </div>
                <div className="mm-batch-footer">
                  <div className="mm-batch-action">
                    <span className="material-symbols-outlined">schedule</span>
                    <span>{batch.action || 'Enroll Free'}</span>
                  </div>
                  <span className="material-symbols-outlined mm-batch-arrow">arrow_forward</span>
                </div>
              </div>
            </article>
          ))}
        </section>
      ) : (
        <div className="mm-empty-container">
          <span className="material-symbols-outlined mm-empty-icon">bookmark_border</span>
          <h3 className="mm-empty-title">No Saved Batches Yet</h3>
          <p className="mm-empty-text">Heart your favorite courses on the Home page to store them locally.</p>
          <Link to="/" className="mm-btn-primary">
            Explore Batches
          </Link>
        </div>
      )}
    </main>
  );
}
