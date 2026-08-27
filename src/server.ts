import express, { Request, Response, NextFunction } from 'express';
import axios from 'axios';
import { config } from './config';
import { registerDevice, unregisterDevice, recordHeartbeat } from './db';

/** Validates the agent's own access token by asking Whatomate itself who
 * it belongs to — reuses Whatomate as the auth authority rather than
 * reimplementing JWT verification here. Attaches the resolved user id to
 * the request for the route handler to use. */
async function requireWhatomateAuth(
  req: Request & { whatomateUserId?: string },
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing Authorization header' });
    return;
  }
  const token = authHeader.slice('Bearer '.length);

  try {
    const response = await axios.get(`${config.whatomateServerUrl}/api/me`, {
      headers: { Authorization: `Bearer ${token}` },
      timeout: 10000,
    });
    const userId = response.data?.data?.id;
    if (!userId) {
      res.status(401).json({ error: 'Could not resolve user from token' });
      return;
    }
    req.whatomateUserId = userId;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

export function createServer() {
  const app = express();
  app.use(express.json());

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.post('/register', requireWhatomateAuth, (req: Request & { whatomateUserId?: string }, res) => {
    const { expo_push_token } = req.body ?? {};
    if (typeof expo_push_token !== 'string' || !expo_push_token) {
      res.status(400).json({ error: 'expo_push_token is required' });
      return;
    }
    registerDevice(req.whatomateUserId!, expo_push_token);
    res.json({ status: 'registered' });
  });

  app.post('/unregister', requireWhatomateAuth, (req, res) => {
    const { expo_push_token } = req.body ?? {};
    if (typeof expo_push_token !== 'string' || !expo_push_token) {
      res.status(400).json({ error: 'expo_push_token is required' });
      return;
    }
    unregisterDevice(expo_push_token);
    res.json({ status: 'unregistered' });
  });

  // Sent periodically while the app is open and connected — lets the
  // bridge know this device is already covered by the app's own local
  // notification, so a push here would just be a redundant duplicate.
  app.post('/heartbeat', requireWhatomateAuth, (req, res) => {
    const { expo_push_token } = req.body ?? {};
    if (typeof expo_push_token !== 'string' || !expo_push_token) {
      res.status(400).json({ error: 'expo_push_token is required' });
      return;
    }
    recordHeartbeat(expo_push_token);
    res.json({ status: 'ok' });
  });

  return app;
}
