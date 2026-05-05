const express = require('express');
const router  = express.Router();
const axios   = require('axios');
const store   = require('../data/store');

function formatPhone(phone) {
  phone = (phone || '').replace(/[\s\-\+]/g, '');
  if (phone.startsWith('2547') || phone.startsWith('2541')) return '0' + phone.slice(3);
  return phone; // 07XXXXXXXXX
}

function normalizePhone(phone) {
  phone = (phone || '').replace(/[\s\-\+]/g, '');
  if (phone.startsWith('0'))   return '254' + phone.slice(1);
  if (phone.startsWith('254')) return phone;
  return phone; // 254XXXXXXXXX
}

function getAuthHeader() {
  return 'Basic ' + Buffer.from(
    (process.env.PAYHERO_USERNAME || '') + ':' + (process.env.PAYHERO_PASSWORD || '')
  ).toString('base64');
}

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/pay/initiate
// Sends STK Push. Stores student by phone number only — no reference matching.
// ─────────────────────────────────────────────────────────────────────────────
router.post('/initiate', async function(req, res) {
  var name  = (req.body.name  || '').trim();
  var phone = (req.body.phone || '').trim();

  if (!name || !phone) {
    return res.json({ success: false, message: 'Name and phone number are required.' });
  }

  var storedPhone  = normalizePhone(phone);   // 254XXXXXXXXX — our internal key
  var payheroPhone = formatPhone(phone);       // 07XXXXXXXXX  — sent to PayHero
  var amount       = store.settings.price;

  console.log('[PAY] initiate:', name, storedPhone, payheroPhone, 'KSh', amount);

  // If already paid just redirect
  var existing = store.students.find(function(s) {
    return s.phone === storedPhone && s.status === 'paid';
  });
  if (existing) {
    return res.json({ success: false, alreadyEnrolled: true,
      phone: storedPhone, name: existing.name,
      message: 'This number already has an active enrolment.' });
  }

  // Remove any old pending record for this phone and create a fresh one
  store.students = store.students.filter(function(s) {
    return !(s.phone === storedPhone && s.status === 'pending');
  });

  var student = {
    phone:     storedPhone,
    name:      name,
    status:    'pending',
    createdAt: new Date().toISOString(),
    paidAt:    null,
  };
  store.students.push(student);

  var username    = process.env.PAYHERO_USERNAME;
  var password    = process.env.PAYHERO_PASSWORD;
  var channelId   = process.env.PAYHERO_CHANNEL_ID;
  var callbackUrl = process.env.CALLBACK_URL ||
    'https://digital-skills-backend.onrender.com/api/pay/callback';

  // TEST MODE — no credentials
  if (!username || !password || !channelId) {
    console.warn('[PAY] TEST MODE — marking paid in 5s');
    setTimeout(function() {
      var s = store.students.find(function(st) {
        return st.phone === storedPhone && st.status === 'pending';
      });
      if (s) { s.status = 'paid'; s.paidAt = new Date().toISOString(); }
    }, 5000);
    return res.json({ success: true, phone: storedPhone, testMode: true });
  }

  var payload = {
    amount:             amount,
    phone_number:       payheroPhone,
    channel_id:         parseInt(channelId, 10),
    provider:           'm-pesa',
    external_reference: storedPhone,   // use phone as external ref — easy to match in callback
    callback_url:       callbackUrl,
    customer_name:      name,
  };

  console.log('[PAY] sending:', JSON.stringify(payload));

  try {
    var phRes = await axios.post(
      'https://backend.payhero.co.ke/api/v2/payments',
      payload,
      { headers: { 'Authorization': getAuthHeader(), 'Content-Type': 'application/json' }, timeout: 20000 }
    );
    console.log('[PAY] PayHero response:', JSON.stringify(phRes.data));

    if (phRes.data && phRes.data.success === false) {
      store.students = store.students.filter(function(s) { return s.phone !== storedPhone; });
      return res.json({ success: false, message: phRes.data.message || 'PayHero rejected the request.' });
    }

    return res.json({ success: true, phone: storedPhone });

  } catch (err) {
    var status  = err.response ? err.response.status : null;
    var errData = err.response ? err.response.data   : null;
    console.error('[PAY] error', status, JSON.stringify(errData || err.message));
    store.students = store.students.filter(function(s) { return s.phone !== storedPhone || s.status === 'paid'; });

    var msg = 'Payment failed. Please try again.';
    if (status === 401) msg = 'Invalid credentials (401). Check Render env vars.';
    else if (status === 400) msg = 'PayHero error (400): ' + (errData ? (errData.message || JSON.stringify(errData)) : err.message);
    else if (status === 403) msg = 'Access denied (403). Check channel ID.';
    else if (err.message && err.message.includes('timeout')) msg = 'Request timed out. Try again.';
    return res.json({ success: false, message: msg });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/pay/status?phone=254XXXXXXXXX
// Frontend polls this. Returns 'pending' or 'paid'. No references needed.
// ─────────────────────────────────────────────────────────────────────────────
router.get('/status', function(req, res) {
  var phone = normalizePhone((req.query.phone || '').trim());
  if (!phone) return res.json({ status: 'not_found' });

  var student = store.students.find(function(s) {
    return s.phone === phone;
  });
  if (!student) return res.json({ status: 'not_found' });

  return res.json({ status: student.status, name: student.name, phone: student.phone });
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/pay/callback
// PayHero calls this after payment. We match by phone — simple and reliable.
// external_reference = the phone number we set (254XXXXXXXXX)
// ─────────────────────────────────────────────────────────────────────────────
router.post('/callback', function(req, res) {
  var body = req.body || {};
  console.log('[CALLBACK] received:', JSON.stringify(body));

  // We set external_reference = phone number (254XXXXXXXXX)
  // PayHero echoes it back as external_reference or user_reference
  var phoneFromRef =
    body.external_reference || body.user_reference ||
    body.ExternalReference  || body.clientReference || '';

  // Also try the phone field directly from callback body
  var phoneFromBody = body.phone || body.Phone || body.msisdn || '';

  // Normalize whichever we got
  var storedPhone = '';
  if (phoneFromRef) {
    storedPhone = normalizePhone(String(phoneFromRef));
  } else if (phoneFromBody) {
    storedPhone = normalizePhone(String(phoneFromBody));
  }

  // Determine success
  var succeeded = false;
  if (body.paymentSuccess === true || body.paymentSuccess === 'true') {
    succeeded = true;
  } else {
    var raw = String(body.status || body.Status || body.ResultCode || body.result_code || '');
    succeeded = (raw.toUpperCase() === 'SUCCESS' || raw.toUpperCase() === 'COMPLETED' ||
                 raw === '0' || Number(raw) === 0);
  }

  console.log('[CALLBACK] storedPhone:', storedPhone, '| succeeded:', succeeded);

  var student = null;

  // Match by phone
  if (storedPhone) {
    // Find most recent pending student with this phone
    var matches = store.students.filter(function(s) {
      return s.phone === storedPhone && s.status === 'pending';
    });
    if (matches.length > 0) {
      matches.sort(function(a, b) { return new Date(b.createdAt) - new Date(a.createdAt); });
      student = matches[0];
    }
  }

  if (student) {
    student.status = succeeded ? 'paid' : 'failed';
    student.paidAt = succeeded ? new Date().toISOString() : null;
    console.log('[CALLBACK] MATCHED & UPDATED:', student.phone, '->', student.status);
  } else {
    console.error('[CALLBACK] NO MATCH. storedPhone:', storedPhone);
    console.log('[CALLBACK] All students:', JSON.stringify(store.students));
  }

  return res.status(200).json({ success: true });
});

// GET callback fallback
router.get('/callback', function(req, res) {
  console.log('[CALLBACK-GET]', JSON.stringify(req.query));
  var phoneFromRef = req.query.external_reference || req.query.user_reference || '';
  var phoneFromQ   = req.query.phone || '';
  var storedPhone  = normalizePhone(phoneFromRef || phoneFromQ);
  var success = (String(req.query.status || '').toUpperCase() === 'SUCCESS' || req.query.status === '0');

  if (storedPhone) {
    var matches = store.students.filter(function(s) {
      return s.phone === storedPhone && s.status === 'pending';
    });
    if (matches.length > 0) {
      matches.sort(function(a, b) { return new Date(b.createdAt) - new Date(a.createdAt); });
      matches[0].status = success ? 'paid' : 'failed';
      matches[0].paidAt = success ? new Date().toISOString() : null;
      console.log('[CALLBACK-GET] Updated', storedPhone, '->', matches[0].status);
    }
  }
  return res.status(200).json({ success: true });
});

module.exports = router;
