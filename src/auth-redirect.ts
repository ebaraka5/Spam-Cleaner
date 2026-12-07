import { broadcastResponseToMainFrame } from '@azure/msal-browser/redirect-bridge';

broadcastResponseToMainFrame().catch((err) => {
  console.error('Microsoft sign-in response could not be processed', err);
  const p = document.querySelector('p');
  if (p) p.textContent = 'Microsoft sign-in could not be completed. You can close this window and try again.';
});
