// @ts-check
/**
 * Contrat du bloc « À replanifier » du calendrier (calendar-planner.html / .js).
 * Demande du 2026-12-22 : l'accueil n'affiche qu'un compteur, lien vers le calendrier ;
 * c'est ici qu'on replanifie. API simulée, horloge au lundi 21/12/2026 10:00 (Paris).
 *
 * Glissée = même définition que l'accueil : en attente, `scheduled` avant 00:00 locale du
 * jour, hors +goal, hors sommeil (wait > maintenant). Source : /api/tasks (contexte de la barre),
 * et les filtres projet/tags de la barre s'appliquent, comme au reste de la colonne.
 *
 *   #a-replanifier         : bloc en tête de la colonne, au-dessus de #unplanned-tasks (hors de lui) ;
 *                            masqué s'il n'y a aucune glissée ; titre contenant « À replanifier (N) »
 *   #a-replanifier-liste   : une .task-card par glissée, triées par scheduled croissant, chacune
 *                            dans un [data-uuid] avec .replanifier-date « prévue le 18/12 ».
 *                            « Prêtes seulement » ne les masque PAS (le nombre doit être celui de l'accueil).
 *   Replanifier : cliquer la carte, puis glisser sur un créneau et valider (même geste que les
 *   tâches non planifiées) -> PUT /api/task/<uuid>/modify avec le nouveau `scheduled` ; la carte
 *   quitte le bloc, le nombre baisse, et l'ancien bloc du calendrier disparaît (un seul événement).
 *   Refus du serveur ({success:false}) : la carte reste, rien n'est posé, erreur visible.
 */
const { test, expect } = require('@playwright/test');

test.use({ timezoneId: 'Europe/Paris', locale: 'fr-FR', viewport: { width: 1400, height: 1000 } });
test.describe.configure({ mode: 'parallel' });

const MAINTENANT = new Date('2026-12-21T09:00:00Z');
let n = 0;
function tache(champs) {
  n++;
  return {
    uuid: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, id: n, status: 'pending',
    project: 'Perso', tags: [], urgency: 1, entry: '20261201T100000Z', ...champs,
  };
}
const ANCIENNE = tache({ description: "Ranger l'atelier", scheduled: '20261217T230000Z', estTime: 'PT1H' });
const VEILLE = tache({ description: 'Courir 5 km', scheduled: '20261220T100000Z', project: 'Sport', urgency: 9 });
const AUJOURDHUI = tache({ description: 'Ce matin tôt', scheduled: '20261221T060000Z', estTime: 'PT1H' });
const LIBRE = tache({ description: 'Pas encore planifiée', estTime: 'PT30M' });
const OBJECTIF = tache({ description: 'Un objectif', tags: ['goal'], scheduled: '20261201T000000Z' });
const SOMMEIL = tache({ description: 'En sommeil', scheduled: '20261215T000000Z', wait: '20270101T000000Z' });
const TOUTES = [VEILLE, LIBRE, OBJECTIF, AUJOURDHUI, SOMMEIL, ANCIENNE];

async function ouvrir(page, { taches = TOUTES, refus = false } = {}) {
  const etat = { modifs: [] };
  await page.clock.setFixedTime(MAINTENANT);
  await page.route('**/plan.json*', (r) => r.fulfill({ status: 404, body: '' }));
  await page.route('**/api/tasks*', (r) => r.fulfill({ json: { success: true, tasks: taches } }));
  await page.route('**/api/tasks/planned', (r) =>
    r.fulfill({ json: { success: true, data: taches.filter((t) => t.scheduled) } }));
  await page.route('**/api/projects', (r) => r.fulfill({ json: { success: true, projects: [] } }));
  await page.route('**/api/contexts', (r) => r.fulfill({ json: [] }));
  await page.route('**/api/tags', (r) => r.fulfill({ json: { success: true, tags: [] } }));
  await page.route('**/api/task/*/modify', (r) => {
    etat.modifs.push({ uuid: r.request().url().split('/').slice(-2)[0], corps: r.request().postDataJSON() });
    return r.fulfill({ json: refus ? { success: false, error: 'Taskwarrior a refusé' } : { success: true } });
  });
  await page.goto('/calendar-planner.html');
  await expect(page.locator('#unplanned-tasks .task-card')).toHaveCount(
    taches.filter((t) => !t.scheduled).length);
  return etat;
}

const cartes = (page) => page.locator('#a-replanifier-liste .task-card');

async function poserSurLaGrille(page) {
  const panneau = page.locator('.toastui-calendar-panel.toastui-calendar-time');
  await expect(panneau).toBeVisible();
  const pb = await panneau.boundingBox();
  const cb = await panneau.locator('.toastui-calendar-column').nth(1).boundingBox();
  const fenetre = page.viewportSize();
  if (!pb || !cb || !fenetre) throw new Error('grille introuvable');
  // La colonne déborde du panneau défilant : viser le milieu de sa partie visible.
  const y = (Math.max(pb.y, 0) + Math.min(pb.y + pb.height, fenetre.height)) / 2;
  const x = cb.x + cb.width / 2;
  await page.mouse.move(x, y - 25);
  await page.mouse.down();
  await page.mouse.move(x, y + 25, { steps: 15 });
  await page.mouse.up();
  // Le titre est rempli peu après l'ouverture ; sans titre, « Ajouter » ne fait rien.
  await expect(page.locator('input.toastui-calendar-content[name="title"]')).not.toHaveValue('');
  await page.locator('.toastui-calendar-popup-confirm').click();
}

const evenements = (page, t) => page.evaluate(
  // @ts-ignore : `calendar` est le global de calendar-planner.js
  (uuid) => { const e = calendar.getEvent(uuid, 'scheduled'); return e ? e.start.toDate().toISOString() : null; }, t.uuid);

test.describe('Calendrier : À replanifier', () => {
  test('les glissées, la plus ancienne d’abord, avec leur date, même sans durée', async ({ page }) => {
    await ouvrir(page);
    await expect(page.locator('#a-replanifier')).toBeVisible();
    await expect(page.locator('#a-replanifier')).toContainText('À replanifier (2)');
    await expect(cartes(page).locator('.task-description')).toHaveText(["Ranger l'atelier", 'Courir 5 km']);
    await expect(page.locator('#a-replanifier-liste .replanifier-date'))
      .toHaveText(['prévue le 18/12', 'prévue le 20/12']);
    await expect(page.locator('#unplanned-tasks #a-replanifier')).toHaveCount(0);
  });

  test('aucune glissée : bloc masqué', async ({ page }) => {
    await ouvrir(page, { taches: [LIBRE, AUJOURDHUI, OBJECTIF, SOMMEIL] });
    await expect(page.locator('#a-replanifier')).toBeHidden();
  });

  test('le filtre projet de la barre s’applique', async ({ page }) => {
    await ouvrir(page);
    await expect(cartes(page)).toHaveCount(2);
    await page.locator('#tw-project').fill('Sport');
    await expect(cartes(page)).toHaveCount(1);
    await expect(page.locator('#a-replanifier')).toContainText('À replanifier (1)');
  });

  test('replanifier : nouvelle date envoyée, carte retirée, ancien créneau effacé', async ({ page }) => {
    const etat = await ouvrir(page);
    await cartes(page).first().locator('.task-description').click();
    await poserSurLaGrille(page);
    await expect.poll(() => etat.modifs.length).toBe(1);
    expect(etat.modifs[0].uuid).toBe(ANCIENNE.uuid);
    expect(etat.modifs[0].corps.description).toBe(ANCIENNE.description);
    expect(etat.modifs[0].corps.scheduled).toMatch(/^\d{8}T\d{6}Z$/);
    expect(etat.modifs[0].corps.scheduled > '20261220T230000Z').toBe(true);
    await expect(cartes(page)).toHaveCount(1);
    await expect(page.locator('#a-replanifier')).toContainText('À replanifier (1)');
    await expect(page.locator('.toastui-calendar-grid-selection')).toHaveCount(0);
    const debut = await evenements(page, ANCIENNE);
    expect(debut && debut > '2026-12-20T23:00').toBeTruthy();
    await expect(page.locator('#unplanned-tasks .task-card')).toHaveCount(1);
  });

  test('refus du serveur : la carte reste, le créneau n’est pas posé', async ({ page }) => {
    const messages = [];
    page.on('dialog', (d) => { messages.push(d.message()); d.dismiss(); });
    const etat = await ouvrir(page, { refus: true });
    await cartes(page).first().locator('.task-description').click();
    await poserSurLaGrille(page);
    await expect.poll(() => etat.modifs.length).toBe(1);
    await expect.poll(() => messages.join(' ')).toContain('Taskwarrior a refusé');
    await expect(cartes(page)).toHaveCount(2);
    expect(await evenements(page, ANCIENNE)).toBe('2026-12-17T23:00:00.000Z');
  });
});
