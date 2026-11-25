// Company head office -> IANA time zone. Shared by the app (DM timing) and the Worker (push at the founder's 8 AM).
const US_TZ = {
  'America/Los_Angeles': 'CA WA OR NV', 'America/Denver': 'CO UT NM ID MT WY', 'America/Phoenix': 'AZ',
  'America/Chicago': 'TX IL MN MO TN WI LA OK KS NE AL IA AR MS ND SD',
  'America/New_York': 'NY MA FL GA NC VA PA DC NJ MD OH MI CT RI NH VT ME SC DE KY IN WV',
};
const PLACE_TZ = [
  [/\b(india|bengaluru|bangalore|mumbai|delhi|gurgaon|gurugram|noida|pune|hyderabad|chennai|kolkata)\b/i, 'Asia/Kolkata'],
  [/\b(united kingdom|england|scotland|london|uk)\b/i, 'Europe/London'], [/\b(ireland|dublin)\b/i, 'Europe/Dublin'],
  [/\b(portugal|lisbon)\b/i, 'Europe/Lisbon'], [/\b(finland|estonia|tallinn|helsinki|greece|romania|ukraine|bulgaria|lithuania|latvia)\b/i, 'Europe/Helsinki'],
  [/\b(france|paris|germany|berlin|munich|spain|madrid|barcelona|netherlands|amsterdam|sweden|stockholm|switzerland|zurich|italy|milan|poland|warsaw|denmark|copenhagen|norway|oslo|austria|vienna|belgium|czech|prague|hungary|croatia|serbia)\b/i, 'Europe/Paris'],
  [/\b(israel|tel aviv)\b/i, 'Asia/Jerusalem'], [/\b(turkey|istanbul)\b/i, 'Europe/Istanbul'], [/\b(uae|dubai|abu dhabi)\b/i, 'Asia/Dubai'], [/\b(saudi|riyadh)\b/i, 'Asia/Riyadh'], [/\b(jordan|amman)\b/i, 'Asia/Amman'], [/\bcayman\b/i, 'America/Cayman'],
  [/\b(singapore)\b/i, 'Asia/Singapore'], [/\b(japan|tokyo)\b/i, 'Asia/Tokyo'], [/\b(korea|seoul)\b/i, 'Asia/Seoul'],
  [/\b(hong kong)\b/i, 'Asia/Hong_Kong'], [/\b(china|shanghai|beijing|shenzhen)\b/i, 'Asia/Shanghai'], [/\b(indonesia|jakarta)\b/i, 'Asia/Jakarta'],
  [/\b(philippines|manila)\b/i, 'Asia/Manila'], [/\b(vietnam)\b/i, 'Asia/Ho_Chi_Minh'], [/\b(pakistan|karachi|lahore)\b/i, 'Asia/Karachi'],
  [/\b(bangladesh|dhaka)\b/i, 'Asia/Dhaka'], [/\b(sydney|nsw|melbourne|vic)\b.*australia|australia/i, 'Australia/Sydney'],
  [/\b(new zealand|auckland)\b/i, 'Pacific/Auckland'], [/\b(brazil|são paulo|sao paulo|rio)\b/i, 'America/Sao_Paulo'],
  [/\b(argentina|buenos aires)\b/i, 'America/Argentina/Buenos_Aires'], [/\b(mexico)\b/i, 'America/Mexico_City'],
  [/\b(colombia|bogot)/i, 'America/Bogota'], [/\b(chile|santiago)\b/i, 'America/Santiago'],
  [/\b(nigeria|lagos)\b/i, 'Africa/Lagos'], [/\b(kenya|nairobi)\b/i, 'Africa/Nairobi'], [/\b(egypt|cairo)\b/i, 'Africa/Cairo'],
  [/\b(south africa|cape town|johannesburg)\b/i, 'Africa/Johannesburg'],
  [/\b(BC|vancouver)\b.*canada/i, 'America/Vancouver'], [/\b(AB|calgary|edmonton)\b.*canada/i, 'America/Edmonton'], [/canada|toronto|montreal|ottawa/i, 'America/Toronto'],
  [/\b(san francisco|sf|bay area|palo alto|mountain view|los angeles|seattle)\b/i, 'America/Los_Angeles'], [/\b(new york|nyc|boston|miami)\b/i, 'America/New_York'],
];
export function tzForPlace(place) {
  const p = String(place || '');
  if (!p) return null;
  const us = p.match(/,\s*([A-Z]{2}),\s*(USA|United States)/);
  if (us) for (const [tz, states] of Object.entries(US_TZ)) if (states.split(' ').includes(us[1])) return tz;
  for (const [re, tz] of PLACE_TZ) if (re.test(p)) return tz;
  if (/\b(USA|United States)\b/.test(p)) return 'America/New_York';
  return null;
}
