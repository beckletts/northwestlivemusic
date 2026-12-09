// Runs the whole Express app as one Netlify Function.
// Static files in /public are served by Netlify's CDN first (preferStatic);
// every other path is handled here.
import serverless from 'serverless-http';
import { withLambda } from '@netlify/aws-lambda-compat';
import appModule from '../../src/app.js';

process.env.COOKIE_SECURE ??= '1'; // Netlify always serves over HTTPS
process.env.TRUST_PROXY ??= '1'; // client IP comes from Netlify's proxy headers

const handler = serverless(appModule.createApp());

export default withLambda((event, context) => handler(event, context));

export const config = {
  path: '/*',
  preferStatic: true,
};
