import { test, expect } from '@playwright/test';
import path from 'path';

test('complete user journey', async ({ page, request, context }) => {
  // 1. Login as the seeded user
  const res = await request.post('http://localhost:4000/auth/test-login', {
    data: {
      secret: 'e2e-secret-123456789012345678901',
      email: 'demo.user@example.com',
      name: 'Demo User'
    }
  });
  if (!res.ok()) {
    console.error('Login failed:', await res.text());
  }
  expect(res.ok()).toBeTruthy();
  const cookies = await request.storageState();
  await context.addCookies(cookies.cookies);

  // 2. Dashboard -> Scheduled View
  await page.goto('/');
  await expect(page.getByText('Demo User')).toBeVisible({ timeout: 10000 });
  
  // 3. Compose
  await page.click('text=Compose');
  await expect(page.getByRole('heading', { name: 'Compose New Email' })).toBeVisible();

  // 4. Fill email details
  const uniqueSubject = `E2E Test Subject ${Date.now()}`;
  await page.fill('input[name="subject"]', uniqueSubject);
  
  await page.locator('[aria-label="Message"]').fill('Hello from E2E tests!');

  // 5. Upload recipients
  // Let's create a temporary CSV in memory or wait, setInputFiles needs a physical file
  const fs = require('fs');
  const csvPath = path.join(__dirname, 'recipients.csv');
  fs.writeFileSync(csvPath, 'email,name\ntest1@example.com,Test 1\ntest2@example.com,Test 2');
  
  // Find the file input and upload
  const fileInput = page.locator('input[type="file"]');
  await fileInput.setInputFiles(csvPath);
  
  // Expect the filename to appear in the summary
  await expect(page.getByText('recipients.csv')).toBeVisible();

  // 6. Schedule
  // The test has a short window setup in worker (RATE_LIMIT_WINDOW_MS=2000)
  // Let's schedule it immediately by clicking "Done" on the Send Later popover if it exists,
  // The submit button on Compose is 'Send' or 'Send Later'. Since we didn't pick a date, it's 'Send'.
  await page.click('button:has-text("Send")');
  
  // Now the ScheduleSummaryDialog appears, with a "Schedule" button
  await page.click('button:has-text("Schedule")');
  
  // We should be redirected to Scheduled view and see our subject
  await expect(page.getByText(uniqueSubject)).toBeVisible();

  // 7. Worker processes -> Sent view
  // Wait for it to be processed (since we have a worker running)
  // It should move to Sent
  await page.getByRole('link', { name: /^Sent/ }).click();
  
  // The worker will process it. It might take a few seconds
  await expect(page.getByText(uniqueSubject).first()).toBeVisible({ timeout: 15000 });

  // 8. Search
  // We type in the search box
  const searchInput = page.getByPlaceholder('Search');
  await searchInput.fill(uniqueSubject);
  
  // We should still see it
  await expect(page.getByText(uniqueSubject).first()).toBeVisible();

  // Cleanup
  fs.unlinkSync(csvPath);
});
