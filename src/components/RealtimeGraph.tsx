import { useEffect, useRef } from 'react';

interface RealtimeGraphProps {
  data: number;
  color: string;
  max: number;
  label: string;
  unit: string;
}

export function RealtimeGraph({ data, color, max, label, unit }: RealtimeGraphProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dataHistory = useRef<number[]>([]);
  const MAX_POINTS = 100;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Update history
    dataHistory.current.push(data);
    if (dataHistory.current.length > MAX_POINTS) {
      dataHistory.current.shift();
    }

    // Draw
    const { width, height } = canvas;
    ctx.clearRect(0, 0, width, height);

    // Draw background grid
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
    ctx.lineWidth = 1;
    for (let i = 0; i < 4; i++) {
      const y = (height / 4) * i;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    // Draw line
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';

    const stepX = width / (MAX_POINTS - 1);
    dataHistory.current.forEach((val, i) => {
      const x = i * stepX;
      const normalizedVal = Math.min(val / max, 1);
      const y = height - normalizedVal * height;
      
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Draw area under line
    ctx.lineTo(width, height);
    ctx.lineTo(0, height);
    ctx.fillStyle = `${color}22`; // Add transparency
    ctx.fill();

  }, [data, color, max]);

  return (
    <div className="bg-card p-4 rounded-xl border border-white/5 shadow-lg">
      <div className="flex justify-between items-end mb-2">
        <div>
          <p className="text-xs font-mono uppercase tracking-wider text-slate-400">{label}</p>
          <h3 className="text-2xl font-bold font-mono text-white">
            {data.toLocaleString(undefined, { maximumFractionDigits: 2 })}
            <span className="text-sm font-normal text-slate-500 ml-1">{unit}</span>
          </h3>
        </div>
        <div className="text-xs font-mono text-slate-500">
          Tối đa: {max}{unit}
        </div>
      </div>
      <canvas
        ref={canvasRef}
        width={300}
        height={80}
        className="w-full h-20 graph-canvas"
      />
    </div>
  );
}
