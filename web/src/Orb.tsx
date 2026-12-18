import { useEffect, useRef } from "react";

export default function Orb() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let visible = true;
    let width = 0;
    let pointerX = 0;
    let pointerY = 0;
    const points = Array.from({ length: 15000 }, (_, i) => {
      const z = 1 - 2 * (i + 0.5) / 15000;
      const a = i * Math.PI * (3 - Math.sqrt(5));
      const r = Math.sqrt(1 - z * z);
      return { x: r * Math.cos(a), y: r * Math.sin(a), z, a };
    });
    function draw(time: number) {
      if (!canvas || !ctx || !width) return;
      const t = motion.matches ? 0 : time * 0.00023;
      const size = width;
      const scale = size * 0.39;
      ctx.clearRect(0, 0, size, size);
      const angle = t + pointerX * 0.18;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      for (const p of points) {
        const x = p.x * cos - p.z * sin;
        const z = p.x * sin + p.z * cos;
        const y = p.y;
        const wave = 1 + 0.065 * Math.sin(p.a * 3 + t * 2 + z * 4)
          + 0.045 * Math.cos(p.a * 5 - t * 2 + y * 5);
        const px = size / 2 + scale * (x * wave + pointerX * z * 0.035);
        const py = size / 2 + scale * (y * wave + pointerY * z * 0.035);
        const blend = (x + y + 2) / 4;
        const r = Math.min(255, 100 + 145 * blend + 18 * z);
        const g = Math.min(255, 183 - 58 * blend + 40 * z);
        const b = Math.min(255, 228 + 24 * z);
        ctx.fillStyle = `rgba(${r},${g},${b},${0.38 + (z + 1) * 0.29})`;
        const radius = 0.55 + (z + 1) * 0.46;
        ctx.beginPath();
        ctx.arc(px, py, radius * size / 520, 0, Math.PI * 2);
        ctx.fill();
      }
      if (visible && !motion.matches) frame = requestAnimationFrame(draw);
    }
    function restart() {
      cancelAnimationFrame(frame);
      if (visible) frame = requestAnimationFrame(draw);
    }
    const resize = new ResizeObserver(() => {
      if (!canvas || !ctx) return;
      width = canvas.clientWidth;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = width * ratio;
      canvas.height = width * ratio;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      restart();
    });
    const intersection = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      restart();
    });
    function move(event: PointerEvent) {
      pointerX = event.clientX / window.innerWidth * 2 - 1;
      pointerY = event.clientY / window.innerHeight * 2 - 1;
    }
    resize.observe(canvas);
    intersection.observe(canvas);
    window.addEventListener("pointermove", move);
    motion.addEventListener("change", restart);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      intersection.disconnect();
      window.removeEventListener("pointermove", move);
      motion.removeEventListener("change", restart);
    };
  }, []);
  return <div className="orb-glow"><canvas ref={ref} className="orb" aria-hidden="true" /></div>;
}
