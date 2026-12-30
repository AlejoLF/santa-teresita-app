'use client';

import { useEffect } from 'react';

/**
 * iPhone: Safari ignora `user-scalable=no`, así que el pellizco se corta acá.
 * (El doble toque lo corta `touch-action` en globals.css.)
 */
export function SinZoom() {
  useEffect(() => {
    const cortar = (e: Event) => e.preventDefault();
    const eventos = ['gesturestart', 'gesturechange'];
    eventos.forEach((n) => document.addEventListener(n, cortar, { passive: false }));
    return () => eventos.forEach((n) => document.removeEventListener(n, cortar));
  }, []);
  return null;
}
