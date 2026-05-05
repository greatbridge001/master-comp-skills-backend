// ===== ASSIGNMENTS ROUTE =====
// Receives submitted assignments from students.
// Stores them in memory and forwards to admin WhatsApp via CallMeBot.
const express = require('express');
const router  = express.Router();
const axios   = require('axios');

// In-memory store (swap for DB in production)
const submissions = [];

// POST /api/assignments/submit
router.post('/submit', async (req, res) => {
  const { phone, name, moduleId, moduleTitle, answer } = req.body;
  if (!answer) return res.status(400).json({ success: false });

  const submission = {
    id:          submissions.length + 1,
    phone:       phone || 'Unknown',
    name:        name  || 'Unknown',
    moduleId,
    moduleTitle,
    answer,
    submittedAt: new Date().toISOString(),
  };
  submissions.push(submission);
  console.log(`[Assignment] Received from ${name} (${phone}) — ${moduleTitle}`);

  // ── Forward to admin WhatsApp via CallMeBot (free) ──────────
  // Setup: send "I allow callmebot to send me messages" to +34 644 66 31 42 on WhatsApp
  // Then replace CALLMEBOT_API_KEY in your Render env vars
  const waPhone  = process.env.ADMIN_WHATSAPP || '254769642043';
  const apiKey   = process.env.CALLMEBOT_API_KEY;
  if (apiKey) {
    try {
      const msg = encodeURIComponent(
        `📚 NEW ASSIGNMENT\n` +
        `Student: ${name}\nPhone: ${phone}\n` +
        `Module: ${moduleTitle}\n\n` +
        `Answer:\n${answer.slice(0, 800)}` +
        (answer.length > 800 ? '...(truncated)' : '')
      );
      await axios.get(
        `https://api.callmebot.com/whatsapp.php?phone=${waPhone}&text=${msg}&apikey=${apiKey}`,
        { timeout: 8000 }
      );
      console.log('[CallMeBot] Assignment forwarded to admin WhatsApp');
    } catch(e) {
      console.warn('[CallMeBot] Could not send WhatsApp alert:', e.message);
    }
  }

  res.json({ success: true });
});

// GET /api/assignments — for admin panel
router.get('/', (req, res) => {
  // sort newest first
  const sorted = [...submissions].sort((a, b) => new Date(b.submittedAt) - new Date(a.submittedAt));
  res.json({ count: sorted.length, submissions: sorted });
});

module.exports = router;
module.exports.submissions = submissions;
