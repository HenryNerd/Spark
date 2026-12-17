import { useLayoutEffect, useRef } from 'react';
import { moveAward } from './award-state.mjs';

export function useAwardOrder(awards, save) {
  const active = useRef(null);
  const suppressClick = useRef(false);
  const order = JSON.stringify(awards.map(award => award.id));
  useLayoutEffect(() => () => active.current?.cancel(), [order]);

  function begin(event, from) {
    if (!event.isPrimary || event.button !== 0 || active.current) return;
    suppressClick.current = false;
    const button = event.currentTarget;
    const row = button.closest('tr');
    const rows = Array.from(row.parentElement.rows);
    const bounds = rows.map(item => item.getBoundingClientRect());
    const { pointerId, clientY: start } = event;
    const scroll = window.scrollY;
    let y = start;
    let to = from;
    let frame;
    button.setPointerCapture(pointerId);

    // Keep the table in its saved order until release, even for unequal row heights.
    function preview() {
      const delta = y - start + window.scrollY - scroll;
      const top = bounds[from].top + delta;
      to = from;
      while (to > 0 && top < bounds[to - 1].top + bounds[to - 1].height / 2) to--;
      while (to < rows.length - 1 && top + bounds[from].height > bounds[to + 1].top + bounds[to + 1].height / 2) to++;
      rows.forEach((item, index) => {
        let shift = 0;
        if (index === from) shift = Math.max(bounds[0].top - bounds[from].top,
          Math.min(delta, bounds.at(-1).bottom - bounds[from].bottom));
        else if (index >= to && index < from) shift = bounds[from].height;
        else if (index <= to && index > from) shift = -bounds[from].height;
        item.style.translate = shift ? `0 ${shift}px` : '';
      });
    }

    function scrollAtEdge() {
      const speed = y < 48 ? -10 : y > window.innerHeight - 48 ? 10 : 0;
      if (speed) {
        window.scrollBy(0, speed);
        preview();
      }
      frame = requestAnimationFrame(scrollAtEdge);
    }

    function move(e) {
      y = e.clientY;
      if (!suppressClick.current) {
        if (Math.abs(y - start) < 5) return;
        suppressClick.current = true;
        row.classList.add('award-dragging');
        frame = requestAnimationFrame(scrollAtEdge);
      }
      preview();
    }

    function cancel() {
      active.current = null;
      cancelAnimationFrame(frame);
      row.classList.remove('award-dragging');
      rows.forEach(item => { item.style.translate = ''; });
      window.removeEventListener('keydown', escape);
      window.removeEventListener('blur', cancel);
    }

    function escape(e) {
      if (e.key === 'Escape') {
        suppressClick.current = true;
        cancel();
      }
    }

    window.addEventListener('keydown', escape);
    window.addEventListener('blur', cancel);
    active.current = { pointerId, move, cancel, drop(e) {
      move(e);
      cancel();
      if (to !== from) save(state => moveAward(state, awards[from].id, to - from));
    } };
  }

  const gesture = e => active.current?.pointerId === e.pointerId ? active.current : null;
  return (index, direction) => ({
    onPointerDown: e => begin(e, index),
    onPointerMove: e => gesture(e)?.move(e),
    onPointerUp: e => gesture(e)?.drop(e),
    onPointerCancel: e => gesture(e)?.cancel(),
    onLostPointerCapture: e => gesture(e)?.cancel(),
    onClick: e => {
      if (!e.detail || !suppressClick.current) save(state => moveAward(state, awards[index].id, direction));
    }
  });
}
