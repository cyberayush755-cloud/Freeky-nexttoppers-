import { ArrowUpRight, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

const TELEGRAM_URL = 'https://t.me/Pwbypassstudy';

interface TelegramPopupProps {
  onClose: () => void;
}

export default function TelegramPopup({ onClose }: TelegramPopupProps) {
  const [isVisible, setIsVisible] = useState(false);
  const [isClosing, setIsClosing] = useState(false);
  const isClosingRef = useRef(false);
  const closeTimerRef = useRef<number | null>(null);
  const onCloseRef = useRef(onClose);
  const previousOverflowRef = useRef<string>('');

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const restoreBodyScroll = () => {
    const prev = previousOverflowRef.current;
    document.body.style.overflow = prev === 'hidden' ? '' : prev;
  };

  const handleClose = () => {
    if (isClosingRef.current) {
      return;
    }
    isClosingRef.current = true;
    restoreBodyScroll();

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (prefersReducedMotion) {
      onCloseRef.current();
      return;
    }

    setIsClosing(true);
    setIsVisible(false);
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      onCloseRef.current();
    }, 180);
  };

  useEffect(() => {
    const prev = document.body.style.overflow;
    previousOverflowRef.current = prev === 'hidden' ? '' : prev;
    document.body.style.overflow = 'hidden';

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let raf1 = 0;
    let raf2 = 0;

    if (prefersReducedMotion) {
      setIsVisible(true);
    } else {
      raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          if (!isClosingRef.current) {
            setIsVisible(true);
          }
        });
      });
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        handleClose();
      }
    };

    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
      window.removeEventListener('keydown', onKeyDown);
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      restoreBodyScroll();
    };
  }, []);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="telegram-popup-title"
      aria-describedby="telegram-popup-subtitle"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          handleClose();
        }
      }}
      className={`fixed inset-0 z-[99990] flex min-h-dvh w-full items-center justify-center overflow-y-auto bg-black/75 px-4 py-6 backdrop-blur-md transition-opacity duration-[180ms] ease-out sm:px-6 ${
        isClosing ? 'pointer-events-none opacity-0' : isVisible ? 'opacity-100' : 'opacity-0'
      }`}
    >
      <div
        className={`relative w-full max-w-[420px] transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] ${
          isVisible && !isClosing
            ? 'translate-y-0 scale-100 opacity-100'
            : 'translate-y-3 scale-[0.95] opacity-0'
        }`}
      >
        {/* Outer blue and purple ambient gradient glow */}
        <div
          aria-hidden="true"
          className="pointer-events-none -inset-1.5 absolute rounded-[28px] bg-gradient-to-br from-[#229ED9]/40 via-[#6366f1]/30 to-[#a855f7]/40 opacity-85 blur-2xl"
        />

        {/* Gradient hairline border */}
        <div className="relative rounded-[24px] bg-gradient-to-br from-[#38bdf8]/45 via-[#818cf8]/30 to-[#a855f7]/45 p-[1px] shadow-[0_24px_80px_rgba(0,0,0,0.9),0_0_45px_rgba(59,130,246,0.18),0_0_65px_rgba(168,85,247,0.16)]">
          {/* Glassmorphic dark black card */}
          <div className="relative overflow-hidden rounded-[23px] bg-[#07070c]/95 px-6 pt-8 pb-7 text-center backdrop-blur-2xl sm:px-8 sm:pt-9 sm:pb-8">
            {/* Subtle internal radial glows */}
            <div
              aria-hidden="true"
              className="pointer-events-none -top-24 -translate-x-1/2 absolute left-1/2 h-56 w-72 rounded-full bg-[radial-gradient(circle,rgba(56,189,248,0.24)_0%,rgba(129,140,248,0.15)_45%,transparent_75%)] blur-xl"
            />
            <div
              aria-hidden="true"
              className="pointer-events-none -bottom-20 -right-10 absolute h-44 w-44 rounded-full bg-[radial-gradient(circle,rgba(168,85,247,0.22)_0%,transparent_72%)] blur-xl"
            />

            {/* Close (X) button */}
            <button
              type="button"
              onClick={handleClose}
              aria-label="Close Telegram popup"
              className="absolute top-3.5 right-3.5 z-20 flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-white/10 bg-white/[0.06] text-zinc-400 transition-all duration-150 hover:border-white/25 hover:bg-white/[0.14] hover:text-white active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38bdf8]"
            >
              <X className="h-4 w-4 stroke-[2.25]" aria-hidden="true" />
            </button>

            {/* FREEKY STUDY logo */}
            <div className="relative mx-auto mb-5 flex h-24 w-24 items-center justify-center">
              <div
                aria-hidden="true"
                className="absolute inset-0 rounded-2xl bg-gradient-to-br from-[#29b6f6] via-[#4f46e5] to-[#9333ea] opacity-40 blur-lg"
              />
              <div className="relative h-24 w-24 overflow-hidden rounded-2xl border border-white/15 bg-[#0b101b] shadow-[0_12px_30px_rgba(42,171,238,0.32)]">
                <img
                  src="/assets/aistudio/1796463237145_c272d1f1.png"
                  alt="FREEKY STUDY"
                  className="h-full w-full object-contain"
                />
              </div>
            </div>

            {/* Heading */}
            <h2
              id="telegram-popup-title"
              className="relative z-10 m-0 text-[1.25rem] font-black uppercase leading-tight tracking-[0.02em] text-white sm:text-[1.375rem]"
            >
              JOIN OUR TELEGRAM COMMUNITY
            </h2>

            {/* Subtitle */}
            <p
              id="telegram-popup-subtitle"
              className="relative z-10 mt-3 mb-6 text-sm leading-relaxed text-zinc-300/90 sm:text-[15px]"
            >
              Stay connected with FREEKY STUDY and never miss important updates!
            </p>

            {/* Primary CTA */}
            <a
              href={TELEGRAM_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={handleClose}
              className="group relative z-10 inline-flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#229ED9] via-[#4f46e5] to-[#9333ea] px-6 text-sm font-extrabold uppercase tracking-[0.08em] text-white shadow-[0_10px_30px_rgba(59,130,246,0.34),0_4px_16px_rgba(147,51,234,0.28)] ring-1 ring-white/20 transition-all duration-200 hover:-translate-y-0.5 hover:brightness-110 hover:shadow-[0_14px_38px_rgba(59,130,246,0.46),0_6px_22px_rgba(147,51,234,0.4)] active:translate-y-0 active:scale-[0.985] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38bdf8]"
            >
              <span>JOIN TELEGRAM</span>
              <ArrowUpRight
                className="h-4 w-4 stroke-[2.5] transition-transform duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
                aria-hidden="true"
              />
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
