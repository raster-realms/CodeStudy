/**
 * Where a damped spring is `t` seconds after being pulled `amplitude` away from rest and let go.
 * A light damping makes it wobble and settle; at critical damping (and above) it returns without wobbling.
 */
export function springPosition(t: number, amplitude: number, stiffness: number, damping: number, mass: number): number {
  const omega = Math.sqrt(stiffness / mass); // natural frequency
  const zeta = damping / (2 * Math.sqrt(stiffness * mass)); // damping ratio
  if (zeta >= 1) {
    // Treated as critically damped: no oscillation, the fastest return without overshoot.
    return amplitude * (1 + omega * t) * Math.exp(-omega * t);
  }
  const omegaD = omega * Math.sqrt(1 - zeta * zeta); // the frequency it actually wobbles at
  return amplitude * Math.exp(-zeta * omega * t) * Math.cos(omegaD * t);
}
