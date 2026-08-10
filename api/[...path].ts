import app from '../server/app.js'

/**
 * Vercel routes every /api/* request through this Node function. The Express
 * application retains the complete request path, so its existing /api routes
 * work unchanged in production and during local development.
 */
export default app
