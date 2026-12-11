/** Numéros de téléphone sénégalais : « 77 123 45 67 », « +221 77 123 45 67 », « 00221771234567 » → « +221771234567 ». */
export function normalizeSnPhone(input: string): string | null {
  let d = input.replace(/[\s.\-()]/g, "");
  if (d.startsWith("+")) d = d.slice(1);
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("221")) d = d.slice(3);
  if (!/^\d{9}$/.test(d)) return null;
  // Mobiles : 70, 75, 76, 77, 78 ; fixes : 33 ; (30 = lignes d'entreprise)
  if (!/^(7[05678]|3[03])/.test(d)) return null;
  return `+221${d}`;
}

/** Affichage lisible : « +221771234567 » → « 77 123 45 67 ». */
export function formatSnPhone(normalized: string): string {
  const m = /^\+221(\d{2})(\d{3})(\d{2})(\d{2})$/.exec(normalized);
  return m ? `${m[1]} ${m[2]} ${m[3]} ${m[4]}` : normalized;
}
