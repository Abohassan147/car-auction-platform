import { useReducedMotion } from 'framer-motion';

export default function useEntrance(index = 0) {
  const reduced = useReducedMotion();
  if (reduced) return { initial: false };
  return {
    initial: { opacity: 0, y: 12 },
    whileInView: { opacity: 1, y: 0 },
    viewport: { once: true, margin: '48px' },
    transition: { duration: 0.38, delay: (index % 4) * 0.045, ease: 'easeOut' },
  };
}
