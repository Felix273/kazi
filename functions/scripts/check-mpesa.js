'use strict';

// Checks the M-Pesa settings in one or more environment files, and asks Daraja
// whether it accepts the consumer key and secret. Never prints a value or moves money.

const axios = require('axios');

const REQUIRED = [
  'MPESA_CONSUMER_KEY',
  'MPESA_CONSUMER_SECRET',
  'MPESA_SHORTCODE',
  'MPESA_PASSKEY',
  'MPESA_CALLBACK_URL',
  'MPESA_B2C_SHORTCODE',
  'MPESA_B2C_INITIATOR',
  'MPESA_B2C_SECURITY_CREDENTIAL',
  'MPESA_B2C_RESULT_URL',
  'MPESA_B2C_TIMEOUT_URL',
];

async function main() {
  const files = process.argv.slice(2);
  if (files.length === 0) {
    throw new Error('Usage: node check-mpesa.js <settings file> <secrets file>');
  }
  // Settings already in the shell would hide what the file contains.
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('MPESA_')) delete process.env[key];
  }
  files.forEach((file) => process.loadEnvFile(file));

  const missing = REQUIRED.filter((key) => !process.env[key]);
  if (missing.length > 0) throw new Error(`Missing: ${missing.join(', ')}`);

  const isProduction = process.env.MPESA_ENV === 'production';
  console.log(`Environment: ${isProduction ? 'PRODUCTION' : 'sandbox'}`);
  console.log(
    `Payments: ${process.env.MPESA_MOCK === 'true' ? 'demo (MPESA_MOCK=true)' : 'sent to Daraja'}`,
  );

  const host = isProduction ? 'api.safaricom.co.ke' : 'sandbox.safaricom.co.ke';
  try {
    const { data } = await axios.get(
      `https://${host}/oauth/v1/generate?grant_type=client_credentials`,
      {
        auth: {
          username: process.env.MPESA_CONSUMER_KEY,
          password: process.env.MPESA_CONSUMER_SECRET,
        },
        timeout: 20000,
      },
    );
    if (!data.access_token) throw new Error('no access token was returned');
  } catch (error) {
    // Only the message: the error object also contains the credentials.
    throw new Error(`Daraja did not accept the key and secret: ${error.message}`);
  }
  console.log('Daraja accepted the consumer key and secret.');
  console.log('The passkey and B2C settings are only tested by a real sandbox payment.');
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
