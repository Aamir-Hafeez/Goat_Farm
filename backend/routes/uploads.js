/**
 * Photo upload route: stores an image in R2 and returns its public URL.
 */
'use strict';

const express = require('express');
const router = express.Router();
const { authenticateToken } = require('../middleware/auth');
const storage = require('../services/storage');

router.use(authenticateToken);

// POST /api/uploads  { data_url } -> { data: { url } }
// Without R2 configured, the data URL is returned unchanged (stored inline).
router.post('/', async (req, res) => {
  const { data_url } = req.body || {};
  if (typeof data_url !== 'string' || !data_url.startsWith('data:image/')) {
    return res.status(400).json({ status: 'error', message: 'data_url must be an image data URL' });
  }
  if (!storage.isEnabled()) {
    return res.json({ status: 'success', data: { url: data_url } });
  }
  try {
    const url = await storage.uploadDataUrl(data_url);
    res.json({ status: 'success', data: { url } });
  } catch (err) {
    console.error('R2 upload failed', err);
    res.status(500).json({ status: 'error', message: 'Photo upload failed' });
  }
});

module.exports = router;
