/** Excel stores number formats separately from the unrounded value. Only handle
 * unambiguous patterns. Never guess a date or an identifier from the value alone. */
const BUILTINS: string[] = [
  '', '0', '0.00', '#,##0', '#,##0.00', '', '', '', '', '0%', '0.00%', '0.00E+00',
  '', '', 'm/d/yy', 'd-mmm-yy', 'd-mmm', 'mmm-yy', 'h:mm AM/PM', 'h:mm:ss AM/PM',
  'h:mm', 'h:mm:ss', 'm/d/yy h:mm'
];

export function builtinFormat(id: number): string {
  if (id >= 0 && id < BUILTINS.length) { return BUILTINS[id]; }
  if (id === 37 || id === 38) { return '#,##0;(#,##0)'; }
  if (id === 39 || id === 40) { return '#,##0.00;(#,##0.00)'; }
  if (id === 45) { return 'mm:ss'; }
  if (id === 46) { return '[h]:mm:ss'; }
  return '';
}

const MONTHS: string[] = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const DAYS: string[] = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];

function dateDisplay(value: number, code: string, use1904: boolean): string {
  const format = code.toLowerCase().replace(/"([年月日时分秒])"/g, '$1').replace(/\\([\/: .-])/g, '$1');
  if (!/^[ymdhsap年月日时分秒\[\]\/: .,-]+$/.test(format) || value < 0 || value > 2958465) { return ''; }
  const totalSeconds = Math.round(value * 86400);
  const serial = /h|s/.test(format) ? Math.floor(totalSeconds / 86400) : Math.floor(value);
  // Excel's 1900 system includes the fictitious leap day at serial 60.
  const days = use1904 ? serial + 1462 : serial;
  const date = new Date((days - 25569 + (days < 60 ? 1 : 0)) * 86400000);
  const month = days === 60 ? 2 : date.getUTCMonth() + 1;
  const day = days === 60 ? 29 : date.getUTCDate();
  const year = date.getUTCFullYear();
  const hour = Math.floor(totalSeconds / 3600) % 24;
  const minute = Math.floor(totalSeconds / 60) % 60;
  const twelve = format.includes('am/pm');
  let result = '';
  let previous = '';
  const parts = format.match(/yyyy|yy|m+|d+|\[h\]|h+|s+|am\/pm|./g) ?? [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    let num = -1;
    if (p === 'yyyy') { num = year; }
    else if (p === 'yy') { num = year % 100; }
    else if (p === 'm' || p === 'mm') {
      num = previous === 'h' || (parts[i + 1] === ':' && parts[i + 2]?.startsWith('s')) ? minute : month;
    } else if (p === 'mmm' || p === 'mmmm') {
      result += p === 'mmm' ? MONTHS[month - 1].slice(0, 3) : MONTHS[month - 1];
    } else if (p === 'd' || p === 'dd') { num = day; }
    else if (p === 'ddd' || p === 'dddd') {
      const name = DAYS[date.getUTCDay()];
      result += p === 'ddd' ? name.slice(0, 3) : name;
    } else if (p === 'h' || p === 'hh') { num = twelve ? (hour % 12 || 12) : hour; }
    else if (p === '[h]') { result += String(Math.floor(totalSeconds / 3600)); }
    else if (p === 's' || p === 'ss') { num = totalSeconds % 60; }
    else if (p === 'am/pm') { result += hour < 12 ? 'AM' : 'PM'; }
    else if (p.length === 1 && !/[a-z]/.test(p)) { result += p; }
    else { return ''; }
    if (num >= 0) { result += String(num).padStart(p.length, '0'); }
    if (/[ymdhs]/.test(p)) { previous = p === '[h]' ? 'h' : p[0]; }
  }
  return result;
}

// Round the decimal digits in the XML, avoiding a second rounding through binary floats.
function fixedDigits(raw: string, places: number, percent: boolean): string {
  const parts = raw.replace(/^[+-]/, '').toLowerCase().split('e');
  const point = parts[0].indexOf('.');
  const digits = parts[0].replace('.', '');
  const take = (point < 0 ? digits.length : point) + Number(parts[1] ?? '0') + places + (percent ? 2 : 0);
  if (take > 96) { return ''; }
  let scaled = take > 0 ? digits.slice(0, take).padEnd(take, '0') : '0';
  if (take >= 0 && take < digits.length && digits[take] >= '5') {
    let i = scaled.length - 1;
    while (i >= 0 && scaled[i] === '9') { i--; }
    scaled = (i < 0 ? '1' : scaled.slice(0, i) + String(Number(scaled[i]) + 1)) + '0'.repeat(scaled.length - i - 1);
  }
  return scaled.replace(/^0+/, '').padStart(places + 1, '0');
}

export function workbookDisplay(raw: string, code: string, use1904: boolean): string {
  if (!code || code.length > 128 || raw.length > 96 ||
    !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[Ee][+-]?\d+)?$/.test(raw)) { return raw; }
  const number = Number(raw);
  if (!Number.isFinite(number)) { return raw; }
  const sections = code.split(';');
  const negative = number < 0;
  const section = negative && sections.length > 1 ? 1 : number === 0 && sections.length > 2 ? 2 : 0;
  const fmt = sections[section].replace(/^\[(red|black|blue|green|white|yellow|magenta|cyan)\]/i, '')
    .replace(/\[\$([¥￥€£$])-[0-9a-f]+\]/gi, '$1').replace(/"([¥￥€£$])"/g, '$1').replace(/\\([()¥￥€£$-])/g, '$1');
  if (!fmt || fmt === 'General' || fmt === '@') { return raw; }
  if (/[ydhms]/i.test(fmt)) { return dateDisplay(number, fmt, use1904) || raw; }
  const scientific = /^0(\.0{1,12})?[Ee]\+(0{1,3})$/.exec(fmt);
  if (scientific) {
    const pieces = number.toExponential(scientific[1] ? scientific[1].length - 1 : 0).split('e');
    return pieces[0] + 'E' + pieces[1][0] + pieces[1].slice(1).padStart(scientific[2].length, '0');
  }
  const match = /^(\(?-?[¥￥€£$]?)(#,##0|0{1,32})(?:\.(0{0,12})(#{0,12}))?(%?)(\)?)$/.exec(fmt);
  if (!match || match[1].includes('(') !== (match[6] === ')')) { return raw; }
  const minimum = match[3]?.length ?? 0;
  const places = minimum + (match[4]?.length ?? 0);
  const digits = fixedDigits(raw, places, match[5] === '%');
  if (!digits) { return raw; }
  const split = digits.length - places;
  let integer = digits.slice(0, split);
  if (match[2] === '#,##0') { integer = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  else { integer = integer.padStart(match[2].length, '0'); }
  let fraction = digits.slice(split);
  while (fraction.length > minimum && fraction.endsWith('0')) { fraction = fraction.slice(0, -1); }
  const sign = negative && section === 0 ? '-' : '';
  return sign + match[1] + integer + (fraction ? '.' + fraction : '') + match[5] + match[6];
}
