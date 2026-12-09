'use strict';

const { createApp } = require('./src/app');

const PORT = Number(process.env.PORT) || 3000;
const app = createApp();

app.listen(PORT, () => {
  console.log(`North West Live Music running at http://localhost:${PORT}`);
});
