import { ArrowRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

interface WelcomeScreenProps {
  onDismiss?: () => void;
}

export default function WelcomeScreen({ onDismiss }: WelcomeScreenProps) {
  const [isClosing, setIsClosing] = useState(false);
  const [isDismissed, setIsDismissed] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (isDismissed || isClosing) {
      return;
    }

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    return () => {
      document.body.style.overflow = previousOverflow === 'hidden' ? '' : previousOverflow;
    };
  }, [isClosing, isDismissed]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleOpenNow = () => {
    if (isClosing || isDismissed) {
      return;
    }

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (prefersReducedMotion) {
      setIsDismissed(true);
      onDismiss?.();
      return;
    }

    setIsClosing(true);
    timerRef.current = window.setTimeout(() => {
      setIsDismissed(true);
      onDismiss?.();
    }, 180);
  };

  if (isDismissed) {
    return null;
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="welcome-screen-title"
      className={`fixed inset-0 z-[100000] flex min-h-dvh w-full items-center justify-center overflow-hidden bg-[#050505] px-6 py-10 transition-opacity duration-[180ms] ease-out ${
        isClosing ? 'pointer-events-none opacity-0' : 'opacity-100'
      }`}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_62%_46%_at_50%_40%,rgba(88,101,242,0.16),rgba(255,219,60,0.04)_46%,transparent_72%)]"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-4 rounded-2xl border border-white/[0.06] sm:inset-8"
      />

      <div className="relative z-10 flex w-full max-w-2xl flex-col items-center text-center">
        <div
          aria-hidden="true"
          className="mb-7 h-[2px] w-14 rounded-full bg-gradient-to-r from-[#5865f2] via-[#bec2ff] to-[#ffdb3c]"
        />

        <h1
          id="welcome-screen-title"
          className="m-0 text-[clamp(1.85rem,4.8vw,3.5rem)] font-black uppercase leading-[1.08] tracking-[-0.03em] text-[#f5f5f7]"
        >
          WELCOME TO <span className="text-[#bec2ff]">FREEKY</span>{' '}
          <span className="text-[#ffdb3c]">STUDY</span>
        </h1>

        <p className="mt-4 mb-9 text-sm font-bold uppercase tracking-[0.28em] text-[#9b9baf] sm:text-base">
          LET&apos;S STUDY
        </p>

        <button
          type="button"
          onClick={handleOpenNow}
          className="inline-flex h-12 min-w-[176px] cursor-pointer items-center justify-center gap-2.5 rounded-xl bg-[#f5f5f7] px-7 text-sm font-extrabold uppercase tracking-[0.12em] text-[#050505] shadow-[0_8px_28px_rgba(255,255,255,0.12)] transition-[transform,background-color,box-shadow] duration-150 hover:-translate-y-0.5 hover:bg-white hover:shadow-[0_12px_34px_rgba(190,194,255,0.24)] active:translate-y-0 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#bec2ff]"
        >
          <span>OPEN NOW</span>
          <ArrowRight className="h-4 w-4 stroke-[2.5]" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
