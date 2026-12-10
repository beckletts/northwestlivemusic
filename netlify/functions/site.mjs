// Runs the whole Express app as one Netlify Function.
// Static files in /public are served by Netlify's CDN first (preferStatic);
// every other path is handled here.
import serverless from 'serverless-http';
import { withLambda } from '@netlify/aws-lambda-compat';
// The app requires these from src/. Importing them here as well is what makes
// Netlify's dependency tracer ship them with the function.
import 'express';
import 'ejs';
import 'pg';
import 'busboy';
import '@netlify/blobs';
import appModule from '../../src/app.js';

process.env.COOKIE_SECURE ??= '1'; // Netlify always serves over HTTPS
process.env.TRUST_PROXY ??= '1'; // client IP comes from Netlify's proxy headers
process.env.REQUIRE_DATABASE_URL = '1'; // never fall back to a throwaway local database
process.env.UPLOADS_BACKEND = 'blobs'; // photos go to Netlify Blobs

// Photos are binary: serverless-http must base64-encode them for the Lambda-style response.
const handler = serverless(appModule.createApp(), { binary: ['image/*'] });

export default withLambda((event, context) => handler(event, context));

export const config = {
  path: '/*',
  preferStatic: true,
};
