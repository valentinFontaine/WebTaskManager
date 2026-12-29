// @ts-check
/**
 * Contrat : supprimer ou modifier une occurrence récurrente demande « cette occurrence »
 * ou « toutes » (recurrence.js), au lieu de laisser Taskwarrior poser la question au serveur.
 *
 * - La question ne vient que pour une tâche qui a un `parent`.
 * - En modification, seulement si un champ commun change : une date ne vaut que pour
 *   l'occurrence. « Toutes » n'envoie que les champs communs réellement changés.
 * - Annuler n'envoie rien. Réseau entièrement simulé.
 */
const { test, expect } = require('@playwright/test');

const U = 'aaaaaaaa-0000-4000-8000-000000000001';
const TACHE = {
  id: 1, uuid: U, description: 'appeler maman', status: 'pending', entry: '20261201T080000Z',
  due: '20261213T225959Z', project: 'famille', tags: ['phone'], estTime: 'PT30M', urgency: 5,
};
const OCCURRENCE = { ...TACHE, parent: 'aaaaaaaa-0000-4000-8000-000000000000', recur: '3weeks' };

async function ouvrir(page, tache) {
  const vus = { del: [], put: [], listes: 0, dialogues: 0 };
  page.on('dialog', (d) => { vus.dialogues++; d.accept(); });
  await page.route('**/api/tasks*', (r) => { vus.listes++; r.fulfill({ json: { success: true, tasks: [tache] } }); });
  await page.route('**/api/projects', (r) => r.fulfill({ json: { success: true, projects: [] } }));
  await page.route('**/api/contexts', (r) => r.fulfill({ json: [] }));
  await page.route('**/api/tags', (r) => r.fulfill({ json: { success: true, tags: [] } }));
  await page.route('**/api/task/*/delete*', (r) => {
    vus.del.push(new URL(r.request().url()).searchParams.get('portee'));
    r.fulfill({ json: { success: true } });
  });
  await page.route('**/api/task/*/modify', (r) => {
    vus.put.push(r.request().postDataJSON());
    r.fulfill({ json: { success: true, task: tache } });
  });
  await page.goto('/index.html');
  await expect(page.locator('.task-card')).toHaveCount(1);
  await page.locator('.task-card .dropdown-expand').click();
  return vus;
}

const question = (page) => page.locator('dialog.portee-recurrence');
const choix = (page, valeur) => question(page).locator(`button[value="${valeur}"]`);
const supprimer = (page) => page.locator('.task-card [data-task-action="delete"]').click();

test.describe('Occurrence récurrente : une seule ou toutes', () => {
  for (const portee of ['occurrence', 'toutes']) {
    test(`supprimer : ${portee}`, async ({ page }) => {
      const vus = await ouvrir(page, OCCURRENCE);
      const listes = vus.listes;
      await supprimer(page);
      await expect(question(page)).toContainText('appeler maman');
      expect(vus.del).toEqual([]);
      await choix(page, portee).click();
      await expect.poll(() => vus.del).toEqual([portee]);
      await expect(question(page)).toHaveCount(0);
      expect(vus.dialogues).toBe(0);
      if (portee === 'toutes') await expect.poll(() => vus.listes).toBeGreaterThan(listes);
    });
  }

  test('supprimer : Annuler a le focus ; Entrée et Échap ne suppriment rien', async ({ page }) => {
    const vus = await ouvrir(page, OCCURRENCE);
    for (const touche of ['Enter', 'Escape']) {
      await supprimer(page);
      await expect(choix(page, 'annuler')).toBeFocused();
      await page.keyboard.press(touche);
      await expect(question(page)).toHaveCount(0);
    }
    await expect(page.locator('.task-card')).toHaveCount(1);
    expect(vus.del).toEqual([]);
  });

  test('tâche ordinaire : confirmation habituelle, sans la question', async ({ page }) => {
    const vus = await ouvrir(page, TACHE);
    await supprimer(page);
    await expect.poll(() => vus.del.length).toBe(1);
    expect(vus.dialogues).toBe(1);
  });

  test('modifier le projet pour toutes : seul le projet part à la série', async ({ page }) => {
    const vus = await ouvrir(page, OCCURRENCE);
    const listes = vus.listes;
    await page.locator('.task-card .task-edit').click();
    await page.fill('#task-editor-project', 'amis');
    await page.click('#task-editor-save');
    await expect(question(page)).toBeVisible();
    expect(vus.put).toEqual([]);
    await choix(page, 'toutes').click();
    await expect.poll(() => vus.put.length).toBe(1);
    expect(vus.put[0]).toMatchObject({ portee: 'toutes', project: 'amis' });
    for (const champ of ['description', 'tags', 'priority', 'estTime']) {
      expect(vus.put[0]).not.toHaveProperty(champ);
    }
    await expect.poll(() => vus.listes).toBeGreaterThan(listes);
  });

  test('modifier puis annuler : rien ne part, la saisie reste', async ({ page }) => {
    const vus = await ouvrir(page, OCCURRENCE);
    await page.locator('.task-card .task-edit').click();
    await page.fill('#task-editor-project', 'amis');
    await page.click('#task-editor-save');
    await choix(page, 'annuler').click();
    await expect(question(page)).toHaveCount(0);
    await expect(page.locator('#task-editor-project')).toHaveValue('amis');
    expect(vus.put).toEqual([]);
  });

  test('modifier puis Échap : seule la question se ferme, la saisie reste', async ({ page }) => {
    const vus = await ouvrir(page, OCCURRENCE);
    await page.locator('.task-card .task-edit').click();
    await page.fill('#task-editor-project', 'amis');
    await page.click('#task-editor-save');
    await expect(choix(page, 'annuler')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(question(page)).toHaveCount(0);
    await expect(page.locator('#task-editor-project')).toBeVisible();
    await expect(page.locator('#task-editor-project')).toHaveValue('amis');
    expect(vus.put).toEqual([]);
  });

  test('ne changer que la date : pas de question, cette occurrence seulement', async ({ page }) => {
    const vus = await ouvrir(page, OCCURRENCE);
    await page.locator('.task-card .task-edit').click();
    await page.fill('#task-editor-due', '20/12/2026 10:00');
    await page.click('#task-editor-save');
    await expect.poll(() => vus.put.length).toBe(1);
    expect(vus.put[0].portee).toBe('occurrence');
    await expect(question(page)).toHaveCount(0);
  });
});

test.describe('Graphe : supprimer une occurrence récurrente', () => {
  for (const recurrente of [true, false]) {
    test(`tâche ${recurrente ? 'récurrente : le bouton « toutes » envoie portee=toutes' : 'ordinaire : pas de bouton « toutes »'}`, async ({ page }) => {
      const vus = [];
      const noeud = {
        uuid: U, description: 'appeler maman', project: 'famille', estTime: null, due: null,
        externe: false, fige: false, dans_projet: true, reunion: false, recurrente,
      };
      await page.route('**/api/projects', (r) => r.fulfill({ json: { success: true, projects: ['famille'] } }));
      await page.route('**/api/graphe?*', (r) => r.fulfill({ json: { projet: 'famille', projets: ['famille'], noeuds: [noeud], aretes: [] } }));
      await page.route('**/api/task/*/delete*', (r) => {
        vus.push(new URL(r.request().url()).searchParams.get('portee'));
        r.fulfill({ json: { success: true } });
      });
      await page.goto('/graphe.html');
      await page.locator('#graphe-projets').fill('famille');
      await page.locator('.graphe-projets-suggestions li', { hasText: /^famille$/ }).click();
      await page.locator(`[data-uuid="${U}"]`).click();
      await page.locator('#graphe-supprimer').click();
      await expect(page.locator('#graphe-suppression-confirmer')).toBeVisible();
      const toutes = page.locator('#graphe-suppression-toutes');
      if (!recurrente) {
        await expect(toutes).toBeHidden();
        return;
      }
      await toutes.click();
      await expect.poll(() => vus).toEqual(['toutes']);
    });
  }
});
