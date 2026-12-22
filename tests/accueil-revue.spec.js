// @ts-check
/**
 * Contrat du bandeau « Revue hebdo à faire » de l'accueil (accueil.html / accueil.js).
 * Décisions du 2026-12-22 (note du chantier objectifs) ; tag `+review` : docs/tags.md.
 *
 * ## Règle
 *   Revue en attente = tâche de GET /api/tasks (en attente) portant le tag `review`,
 *   hors sommeil (wait > maintenant), dont l'échéance est passée : due ≤ maintenant.
 *   Une tâche +review sans due, ou due plus tard, ne compte pas.
 *   #accueil-revue : masqué s'il n'y a aucune revue en attente ;
 *                    sinon « Revue hebdo à faire », et si N ≥ 2 : « Revue hebdo à faire (N en attente) ».
 *   C'est un lien vers revue.html, où l'on fait et clôt la revue ; pas de bouton ici.
 *   #accueil-revue-lien, toujours visible, y mène aussi hors échéance.
 *
 * ## Contexte de la barre nav : ignoré
 *   La revue est transverse. Contexte All : le bandeau se calcule sur la même réponse de /api/tasks
 *   que le bloc « Aujourd'hui » (aucune requête de plus). Contexte actif : une requête dédiée
 *   GET /api/tasks?status=pending, sans paramètre `context`.
 *
 * ## Échec de la requête : bandeau masqué, sans message.
 *
 * Toute l'API est simulée : aucune base touchée. Horloge fixée au lundi 21/12/2026 10:00, Paris.
 */
const { test, expect } = require('@playwright/test');

test.use({ timezoneId: 'Europe/Paris', locale: 'en-US' });
test.describe.configure({ mode: 'parallel' });

const MAINTENANT = new Date('2026-12-21T09:00:00Z');

let n = 0;
function tache(champs) {
  n++;
  const hex = n.toString(16).padStart(12, '0');
  return {
    uuid: `00000000-0000-4000-8000-${hex}`, id: n, status: 'pending', description: `Tâche ${n}`,
    project: 'Perso', tags: [], urgency: 1, entry: '20261201T100000Z', ...champs,
  };
}

const revue = (due, extra = {}) => tache({ description: 'Revue hebdo', tags: ['review'], due, ...extra });
const DUE_CE_MATIN = revue('20261220T230000Z');          // lundi 00:00 locale
const DUE_SEMAINE_PASSEE = revue('20261213T230000Z');    // lundi précédent
const DUE_PLUS_TARD = revue('20261221T120000Z');         // aujourd'hui 13:00, pas encore passée
const SANS_DUE = tache({ description: 'Revue sans date', tags: ['review'] });
const EN_SOMMEIL = revue('20261220T230000Z', { wait: '20261222T000000Z' });
const AUTRE_EN_RETARD = tache({ description: 'Pas une revue', due: '20261219T230000Z' });

async function simuler(page, { taches = [], contexte = '', echec = false } = {}) {
  const etat = { requetes: [] };
  await page.clock.setFixedTime(MAINTENANT);
  await page.addInitScript((ctx) => {
    if (!sessionStorage.getItem('init-fait')) {
      localStorage.setItem('tw-nav-state', JSON.stringify({ statuses: ['pending'], context: ctx }));
      sessionStorage.setItem('init-fait', '1');
    }
  }, contexte);
  await page.route('**/api/goals*', (route) => route.fulfill({ json: { goals: [], illisibles: [] } }));
  await page.route('**/api/tasks*', (route) => {
    const url = new URL(route.request().url());
    const ctx = url.searchParams.get('context');
    etat.requetes.push({ context: ctx, status: url.searchParams.get('status') });
    if (echec) return route.fulfill({ status: 500, json: { detail: 'boum' } });
    // Contexte actif : le serveur filtrerait ; ici il ne renvoie rien, seul le bandeau voit les revues.
    return route.fulfill({ json: { success: true, tasks: ctx ? [] : taches } });
  });
  await page.route('**/api/contexts', (route) =>
    route.fulfill({ json: { success: true, contexts: ['pro', 'perso'] } }));
  await page.route('**/api/projects', (route) => route.fulfill({ json: { success: true, projects: [] } }));
  await page.route('**/api/tags', (route) => route.fulfill({ json: { success: true, tags: [] } }));
  return etat;
}

async function ouvrir(page) {
  await page.goto('/accueil.html');
  // Le bloc Aujourd'hui (même source) est rempli : la page a fini de charger.
  await expect(page.locator('#accueil-a-trier')).toBeVisible();
}

const bandeau = (page) => page.locator('#accueil-revue');

test.describe('Accueil : bandeau « Revue hebdo à faire »', () => {
  test('revue due ce matin : bandeau visible', async ({ page }) => {
    await simuler(page, { taches: [DUE_CE_MATIN] });
    await ouvrir(page);
    await expect(bandeau(page)).toBeVisible();
    await expect(bandeau(page)).toHaveText('Revue hebdo à faire');
    await expect(bandeau(page).locator('button')).toHaveCount(0);
  });

  test('le bandeau mène à la revue', async ({ page }) => {
    await simuler(page, { taches: [DUE_CE_MATIN] });
    await ouvrir(page);
    await bandeau(page).click();
    await expect(page).toHaveURL(/\/revue\.html$/);
  });

  test('sans revue échue, un lien y mène quand même', async ({ page }) => {
    await simuler(page, { taches: [] });
    await ouvrir(page);
    await expect(page.locator('#accueil-revue-lien')).toHaveAttribute('href', /revue\.html$/);
    await expect(page.locator('#accueil-revue-lien')).toBeVisible();
  });

  test('deux revues en attente : leur nombre est affiché', async ({ page }) => {
    await simuler(page, { taches: [DUE_SEMAINE_PASSEE, DUE_CE_MATIN] });
    await ouvrir(page);
    await expect(bandeau(page)).toHaveText('Revue hebdo à faire (2 en attente)');
  });

  test('aucune revue : bandeau masqué', async ({ page }) => {
    await simuler(page, { taches: [AUTRE_EN_RETARD] });
    await ouvrir(page);
    await expect(bandeau(page)).toBeHidden();
  });

  test('ne comptent pas : échéance pas encore passée, sans échéance, en sommeil', async ({ page }) => {
    await simuler(page, { taches: [DUE_PLUS_TARD, SANS_DUE, EN_SOMMEIL, AUTRE_EN_RETARD] });
    await ouvrir(page);
    await expect(bandeau(page)).toBeHidden();
  });

  test('seules les revues échues sont comptées', async ({ page }) => {
    await simuler(page, { taches: [DUE_CE_MATIN, DUE_PLUS_TARD, SANS_DUE, EN_SOMMEIL] });
    await ouvrir(page);
    await expect(bandeau(page)).toHaveText('Revue hebdo à faire');
  });

  test('contexte All : aucune requête de plus que le bloc Aujourd’hui', async ({ page }) => {
    const etat = await simuler(page, { taches: [DUE_CE_MATIN] });
    await ouvrir(page);
    await expect(bandeau(page)).toBeVisible();
    await page.waitForTimeout(300);
    expect(etat.requetes).toEqual([{ context: null, status: null }]);
  });

  test('contexte actif : bandeau calculé sans filtre de contexte', async ({ page }) => {
    const etat = await simuler(page, { taches: [DUE_CE_MATIN], contexte: 'pro' });
    await ouvrir(page);
    await expect(bandeau(page)).toHaveText('Revue hebdo à faire');
    expect(etat.requetes).toContainEqual({ context: 'pro', status: null });
    expect(etat.requetes).toContainEqual({ context: null, status: 'pending' });
  });

  test('changer de contexte garde le bandeau', async ({ page }) => {
    await simuler(page, { taches: [DUE_CE_MATIN], contexte: 'perso' });
    await ouvrir(page);
    await expect(bandeau(page)).toBeVisible();
    await page.locator('.tw-ctx-btn[data-ctx="pro"]').click();
    await page.locator('.tw-ctx-btn[data-ctx=""]').click();
    await expect(bandeau(page)).toHaveText('Revue hebdo à faire');
  });

  test('échec de /api/tasks : bandeau masqué', async ({ page }) => {
    await simuler(page, { taches: [DUE_CE_MATIN], echec: true });
    await page.goto('/accueil.html');
    await expect(page.locator('#accueil-aujourdhui-erreur')).toBeVisible();
    await expect(bandeau(page)).toBeHidden();
  });
});
