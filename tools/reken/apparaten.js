// QR-code: vingerafdruk van een patroon dat met een echte lezer (OpenCV) is nagekeken, en een te lange tekst wordt geweigerd
let qh = 0;
for (const c of apQr('https://voorbeeld.test/#koppel=abc').flat()) qh = (qh * 31 + c) >>> 0;
T('QR-code: bekend patroon', qh, 4127097048);
let qf = ''; try { apQr('x'.repeat(231)); } catch (e) { qf = e.message; }
OK('QR-code: te lang wordt geweigerd', /te lang/.test(qf));
// Alarm vanaf de top: de tekst noemt het percentage, niet een koers
T('koersalarm vanaf de top', alarmLabel({ op: 'top', price: 10 }, String), '10% onder de hoogste koers');
