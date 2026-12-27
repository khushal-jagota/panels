"use client";

import { drawnScale } from '../lib/drawn-scale';
import { useEffect, useRef, useState, useId } from "react";
import { AnimatePresence, animate, motion, useInView, useMotionValue, useMotionValueEvent, useReducedMotion, useTransform, useSpring, type Variants } from "motion/react";
import { motionTokens } from "../lib/chart-motion";
import styles from "./gauge.module.css";
import chartStyles from "./line-chart.module.css";
import { gaugeArc, gaugePoint } from "../lib/gauge-geometry";
import { GaugeVisual } from "./gauge-visual";
import { ChartInspectionContent } from "./chart-inspection-content";

type GaugeTone = "neutral" | "accent" | "success" | "warning" | "danger";
export interface GaugeThreshold { from: number; tone: GaugeTone; label: string; }
export interface GaugeProps { formatValue?: (value:number)=>string; unit?: string; value: number; min?: number; max?: number; label: string; tone?: GaugeTone; thresholds?: GaugeThreshold[]; target?: { value: number; label: string }; }

const rise: Variants = { hidden: (direction: number) => ({ opacity: 0, y: `${.3 * direction}em`, filter: `blur(${motionTokens.blur.soft}px)` }), shown: { opacity: 1, y: 0, filter: "blur(0px)", transition: { duration: motionTokens.duration.standard, ease: [...motionTokens.ease.enter] } }, gone: (direction: number) => ({ opacity: 0, y: `${-.3 * direction}em`, filter: `blur(${motionTokens.blur.subtle}px)`, transition: { duration: motionTokens.duration.fast, ease: [...motionTokens.ease.standard] } }) };
// Same keys as `rise` so the settled style is identical whichever branch renders on the server.
const fade: Variants = { hidden: { opacity: 0, y: 0, filter: "blur(0px)" }, shown: { opacity: 1, y: 0, filter: "blur(0px)", transition: { duration: motionTokens.duration.instant } }, gone: { opacity: 0, y: 0, filter: "blur(0px)", transition: { duration: motionTokens.duration.instant } } };
const reveal = { ...motionTokens.spring.smooth, visualDuration: motionTokens.duration.gaugeReveal };

function Swap({ text, direction = 1 }: { text: string; direction?: number }) {
  const reduceMotion = !!useReducedMotion();
  return <span className={styles.swap}><AnimatePresence mode="popLayout" initial={false} custom={direction}><motion.span key={text} className={styles.text} custom={direction} variants={reduceMotion ? fade : rise} initial="hidden" animate="shown" exit="gone">{text}</motion.span></AnimatePresence></span>;
}

const arcFor = (sweep: number) => gaugeArc(sweep, 3);

export function Gauge({ formatValue = value => `${Math.round(value)}%`, unit = '%', value, min = 0, max = 100, label, tone = "accent", thresholds, target }: GaugeProps) {
  const safeMax = max > min ? max : min + 1;
  const percentage = Math.min(1, Math.max(0, (value - min) / (safeMax - min)));
  const displayValue = value;
  const displayUnit = unit && formatValue(displayValue).endsWith(unit) ? unit : '';
  const formatDigits = (number: number) => {
    const text = formatValue(number);
    return displayUnit && text.endsWith(displayUnit) ? text.slice(0, -displayUnit.length) : text;
  };
  const targetFraction = target ? (target.value - min) / (safeMax - min) : null;
  const showTarget = targetFraction !== null && targetFraction >= 0 && targetFraction <= 1;
  const targetInner = gaugePoint(targetFraction ?? 0, 35), targetOuter = gaugePoint(targetFraction ?? 0, 49);
  const [inspectionSource, setInspectionSource] = useState<'mouse' | 'keyboard' | 'touch' | null>(null);
  const inspecting = inspectionSource !== null;
  const pointerOrigin = useRef<string | null>(null);
  const tooltipId = useId();
  const targetPath = `M ${targetInner.x} ${targetInner.y} L ${targetOuter.x} ${targetOuter.y}`;
  const bands = [...thresholds ?? []].sort((a, b) => a.from - b.from);
  const bandAt = (at: number) => bands.filter(threshold => at >= threshold.from - 1e-6).pop();
  const band = bandAt(value);
  const thresholdsKey = JSON.stringify(bands);
  const ref = useRef<HTMLElement>(null);
  const sizer = useRef<HTMLSpanElement>(null);
  const inView = useInView(ref, { once: true, amount: .5 });
  const reduceMotion = !!useReducedMotion();
  const tipRef = useRef<HTMLDivElement>(null);
  const tipTargetX = useMotionValue(0), tipTargetY = useMotionValue(0);
  const tipX = useSpring(tipTargetX, motionTokens.spring.responsive), tipY = useSpring(tipTargetY, motionTokens.spring.responsive);
  function inspect(source: 'mouse' | 'keyboard' | 'touch', clientX?: number, clientY?: number) {
    const figure = ref.current;
    if (!figure) return;
    const at = figure.getBoundingClientRect(), scale = drawnScale(figure);
    const box = { width: at.width / scale, height: at.height / scale };
    const tw = tipRef.current?.offsetWidth ?? 160, th = tipRef.current?.offsetHeight ?? 80;
    const px = clientX === undefined ? box.width / 2 : (clientX - at.left) / scale;
    const py = clientY === undefined ? box.height / 2 : (clientY - at.top) / scale;
    let x = px + 16;
    if (x + tw > box.width) x = px - 16 - tw;
    x = Math.max(0, Math.min(x, box.width - tw));
    const y = Math.max(0, Math.min(py - th / 2, box.height - th));
    tipTargetX.set(x); tipTargetY.set(y);
    if (!inspecting || reduceMotion) { tipX.jump(x); tipY.jump(y); }
    setInspectionSource(source);
  }
  const sweep = useMotionValue(0);
  const count = useMotionValue(0);
  const digitsWidth = useMotionValue<number | "auto">("auto");
  const [filled, setFilled] = useState(false);
  const [live, setLive] = useState({ thresholdsKey, band });
  const path = useTransform(sweep, arcFor);
  const arcOpacity = useTransform(sweep, current => Math.min(1, Math.max(0, current / .02)));
  const digits = useTransform(count, current => formatDigits(current));
  const [moved, setMoved] = useState({ value: displayValue, direction: 1 });
  if (moved.value !== displayValue) setMoved({ value: displayValue, direction: displayValue < moved.value ? -1 : 1 });

  useEffect(() => {
    // Under reduced motion, the state appears a frame later, after hydration has matched the
    // server.
    if (reduceMotion) { sweep.jump(percentage); count.jump(value); const frame = requestAnimationFrame(() => setFilled(true)); return () => cancelAnimationFrame(frame); }
    if (!inView) return;
    const arc = animate(sweep, percentage, filled ? motionTokens.spring.morph : reveal);
    const number = animate(count, value, { ...(filled ? motionTokens.spring.smooth : reveal), onComplete: () => setFilled(true) });
    return () => { arc.stop(); number.stop(); };
  }, [count, filled, inView, percentage, value, reduceMotion, sweep]);

  useMotionValueEvent(count, "change", current => {
    const next = bandAt(current);
    const changed = thresholdsKey !== live.thresholdsKey || next?.from !== live.band?.from || next?.label !== live.band?.label || next?.tone !== live.band?.tone;
    if (filled) { if (changed) setLive({ thresholdsKey, band: next }); }
    else if (inView && Math.abs(current - value) < 1) { if (changed) setLive({ thresholdsKey, band: next }); setFilled(true); }
  });
  // A changed comparison must invalidate the cached band even when the count stays still.
  const shown = reduceMotion || !filled || thresholdsKey !== live.thresholdsKey ? band : live.band;
  const activeTone = shown?.tone ?? tone;

  useEffect(() => {
    const node = sizer.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    let measured: string | null = null;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const next = entry.borderBoxSize?.[0]?.inlineSize ?? node.offsetWidth;
      if (measured !== null && measured !== node.textContent && !reduceMotion) animate(digitsWidth, next, motionTokens.spring.smooth);
      else digitsWidth.jump(next);
      measured = node.textContent;
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [digitsWidth, reduceMotion]);

  return <figure ref={ref} tabIndex={0} className={[styles.figure, styles[activeTone], styles.inspectable].join(" ")} aria-label={`${label}: ${value} of ${safeMax}${band ? `, ${band.label}` : ""}`} aria-describedby={inspecting?tooltipId:undefined}
    onPointerEnter={event => inspect(event.pointerType === 'mouse' ? 'mouse' : 'touch', event.clientX, event.clientY)}
    onPointerMove={event => inspect(event.pointerType === 'mouse' ? 'mouse' : 'touch', event.clientX, event.clientY)}
    onPointerDown={event => { pointerOrigin.current = event.pointerType; if (event.pointerType !== 'mouse') inspect('touch', event.clientX, event.clientY); }}
    onPointerLeave={event => { if (event.pointerType === 'mouse') setInspectionSource(current => current === 'mouse' ? null : current); }}
    onFocus={event => { if (pointerOrigin.current !== 'mouse' && (pointerOrigin.current !== null || event.currentTarget.matches(':focus-visible'))) inspect(pointerOrigin.current === null ? 'keyboard' : 'touch'); }}
    onBlur={() => { pointerOrigin.current = null; setInspectionSource(current => current === 'mouse' ? current : null); }}
    onKeyDown={event => { pointerOrigin.current = null; if (event.key === 'Escape') { setInspectionSource(null); event.stopPropagation(); } }}>
    <GaugeVisual className={styles.visual} trackClassName={styles.track} fillClassName={styles.arc} readoutClassName={styles.readout} coordinatePrecision={3}
      svgProps={{ role: 'meter', 'aria-label': label, 'aria-valuemin': min, 'aria-valuemax': safeMax, 'aria-valuenow': Math.min(safeMax, Math.max(min, value)), 'aria-valuetext': `${formatValue(displayValue)}${band ? `, ${band.label}` : ""}${target ? `, ${target.label}` : ""}`, focusable: 'false' }}
      fillProps={{ d: path, style: { opacity: arcOpacity } }} readoutProps={{ 'aria-hidden': true }}
      decorations={showTarget && target && <g data-gauge-target={target.value}>
          <path className={styles.targetHalo} d={targetPath}/>
          <path className={styles.targetTick} d={targetPath}/>
        </g>}>
        <span className={styles.number}><motion.span className={styles.digits} style={{ width: digitsWidth }}>{digits}</motion.span>{displayUnit && <span className={styles.unit}>{displayUnit}</span>}<span ref={sizer} className={styles.sizer}>{formatDigits(displayValue)}</span></span>
        {thresholds && <span className={styles.status}><Swap text={filled ? shown?.label ?? "" : ""} direction={moved.direction} /></span>}
    </GaugeVisual>
    <motion.div ref={tipRef} id={tooltipId} role="tooltip" className={[chartStyles.tooltip,styles.inspectionTooltip,'popover-panel'].join(' ')} style={{x:tipX,y:tipY}} data-open={inspecting||undefined} aria-hidden={!inspecting}>
      <ChartInspectionContent label={label} rows={[
        { key: 'actual', label: 'Current', value: formatValue(displayValue), color: 'var(--gauge-color)' },
        ...(target ? [{ key: 'target', label: 'Target', value: formatValue(target.value), color: 'var(--chart-reference)', dashed: true }] : []),
      ]} />
    </motion.div>
    <figcaption><strong><Swap text={label} /></strong></figcaption>
  </figure>;
}

export default Gauge;
