/** Format calculated decimal hours without floating-point artefacts. */
export const formatHours = (value: number | undefined | null): string => {
  const normalized = Number(value ?? 0);
  return Number.isFinite(normalized) ? normalized.toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1') : '0';
};

export const roundHours = (value: number): number => {
  const normalized = Number(value) || 0;
  return Math.round((normalized + Number.EPSILON) * 100) / 100;
};
