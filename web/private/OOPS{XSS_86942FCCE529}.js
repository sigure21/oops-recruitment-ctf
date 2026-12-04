/* Legacy archive decoder. The filename is the XSS proof token. */
export function decodeArchiveToken(token) {
  if (!/^OOPS\{SQLI_[0-9A-F]+\}$/.test(token)) throw new Error('Invalid archive token');
  const data = token.slice(10, -1);
  const key = '3E799AE0B54D951E0B3F57F933C6C30C';
  const bytes = data.match(/../g).map((hex, i) =>
    String.fromCharCode(parseInt(hex, 16) ^ parseInt(key.slice((i % 16) * 2, (i % 16) * 2 + 2), 16)));
  return bytes.join('');
}
