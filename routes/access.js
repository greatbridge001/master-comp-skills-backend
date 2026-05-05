const express = require('express');
const router  = express.Router();
const store   = require('../data/store');

function normalizePhone(phone) {
  phone = (phone || '').replace(/[\s\-\+]/g, '');
  if (phone.startsWith('0'))   return '254' + phone.slice(1);
  if (phone.startsWith('254')) return phone;
  return phone;
}

// POST /api/access/verify
// Code can be a phone number (07... or 254...). Checks for paid status.
router.post('/verify', function(req, res) {
  var code = (req.body.code || '').trim();
  if (!code) return res.json({ success: false, message: 'Phone number is required.' });

  var phone   = normalizePhone(code);
  var student = store.students.find(function(s) {
    return s.phone === phone && s.status === 'paid';
  });

  if (student) {
    return res.json({ success: true, phone: student.phone, name: student.name });
  }
  return res.json({ success: false, message: 'No active enrolment found for this number.' });
});

module.exports = router;
