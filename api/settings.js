export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }
  const sec = Number(req.body?.refreshIntervalSec || 60);
  const allowed = new Set([15, 30, 60, 120, 300]);
  if (!allowed.has(sec)) {
    res.status(400).json({ error: 'اختر مدة تحديث صحيحة (15، 30، 60، 120، أو 300 ثانية)' });
    return;
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.status(200).json({
    ok: true,
    refreshIntervalSec: sec,
    nextRefreshAt: new Date(Date.now() + sec * 1000).toISOString(),
    serverless: true,
  });
}
