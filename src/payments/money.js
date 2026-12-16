export function formatGatewayAmount(kopecks) {
  return (Number(kopecks) / 100).toFixed(2);
}

export function parseGatewayAmount(value) {
  if (typeof value === 'number') value = value.toFixed(2);
  if (typeof value !== 'string' || !/^\d+(\.\d{1,2})?$/.test(value)) return null;
  const [whole, frac = ''] = value.split('.');
  const kopecks = Number(whole) * 100 + Number((frac + '00').slice(0, 2));
  return Number.isSafeInteger(kopecks) ? kopecks : null;
}
