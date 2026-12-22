// @ts-check
/**
 * Contrat de TaskCard (task-card.js), l'objet commun à la liste, au calendrier et à l'accueil.
 * Trois défauts repérés le 2026-12-22, avant de le réutiliser sur l'accueil :
 *   - `dataset.taskData` remplaçait ' par &apos; : éditer « Séances d'orientation » depuis une
 *     carte remplissait la popup (puis enregistrait) « Séances d&apos;orientation » ;
 *   - la description était échappée deux fois : « A & B » s'affichait « A &amp; B » ;
 *   - l'échéance (20261221T220000Z, format compact Taskwarrior) ne s'affichait jamais.
 * API simulée : aucune base touchée.
 */
const { test, expect } = require('@playwright/test');

test.use({ timezoneId: 'Europe/Paris', locale: 'fr-FR' });
test.describe.configure({ mode: 'parallel' });

const TACHE = {
  uuid: '00000000-0000-4000-8000-000000000001', id: 1, status: 'pending', project: 'Sport',
  description: "Séances d'orientation & <b>grec</b>", tags: ['sport'], urgency: 3,
  entry: '20261201T100000Z', due: '20261221T230000Z', estTime: 'PT45M',
};

async function ouvrir(page) {
  await page.route('**/api/tasks*', (r) => r.fulfill({ json: { success: true, tasks: [TACHE] } }));
  await page.route('**/api/projects', (r) => r.fulfill({ json: { success: true, projects: [] } }));
  await page.route('**/api/contexts', (r) => r.fulfill({ json: [] }));
  await page.route('**/api/tags', (r) => r.fulfill({ json: { success: true, tags: [] } }));
  await page.goto('/index.html');
  await expect(page.locator('.task-card')).toHaveCount(1);
  return page.locator('.task-card');
}

test.describe('TaskCard', () => {
  test('description affichée telle quelle, sans entités HTML', async ({ page }) => {
    const carte = await ouvrir(page);
    await expect(carte.locator('.task-description')).toHaveText(TACHE.description);
    await expect(carte.locator('.task-description b')).toHaveCount(0);
  });

  test("Edit : la popup reçoit l'apostrophe intacte", async ({ page }) => {
    const carte = await ouvrir(page);
    await carte.locator('.dropdown-expand').click();
    await carte.locator('.task-edit').click();
    await expect(page.locator('#task-editor-description')).toHaveValue(TACHE.description);
  });

  test("échéance affichée dans le fuseau local", async ({ page }) => {
    const carte = await ouvrir(page);
    await expect(carte.locator('[name="due"]')).toHaveText('22/12/2026');
  });
});
