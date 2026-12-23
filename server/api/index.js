// Vercel serverless entry point. The Express app is shared with the local/Render server.
module.exports = require('../server').app;
