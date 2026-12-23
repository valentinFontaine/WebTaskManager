// @ts-check
/**
 * Contrat de l'écran de revue hebdomadaire : revue.html / revue.js (docs/objectifs.md).
 * Règles de calcul : test_revue.py. API simulée, aucune base touchée.
 *
 * Page : #revue-faites, #revue-objectifs, #revue-en-retard, #revue-a-trier, #revue-semaine (listes, dans cet
 * ordre) ; chacune a un titre `#<id>-titre` avec son nombre. Tâches en TaskCard, objectifs avec la MÊME carte
 * que l'accueil (objectif-card.js). #revue-planifier et #revue-replanifier : liens vers calendar-planner.html.
 * Pied : #revue-clore (bouton, inactif si peut_clore est faux), #revue-blocage (ce qui manque),
 * #revue-programmer (visible seulement si programmee est faux), #revue-message, #revue-erreur.
 * À trier : 20 cartes au plus, puis #revue-a-trier-suite « et N autres ».
 * La revue est transverse : aucune requête ne porte le contexte de la barre.
 */
const { test, expect } = require('@playwright/test');
test.use({ timezoneId: 'Europe/Paris', locale: 'en-US' });
test.describe.configure({ mode: 'parallel' });

const MAINTENANT = new Date('2026-12-21T09:00:00Z');
const t = (n, champs = {}) => ({
  uuid: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, id: n, status: 'pending',
  description: `Tâche ${n}`, project: 'Perso', tags: [], urgency: 1, estTime: 'PT30M', ...champs,
});
const REVUE = t(900, { description: 'Revue hebdo', tags: ['review'], due: '20261220T230000Z' });
const OBJECTIF = {
  uuid: '11111111-1111-4111-8111-111111111111', phrase: "Séances d'orientation", projet: 'Perso.Orientation',
  nature: 'frequency', cible: 8, tolerance: 20, debut: '20261130T230000Z', fin: '20270331T215959Z', creneaux: [],
  statut: { statut: 'a_risque', realise: 3, attendu: 4, cible: 8, sans_duree: 0 }, taches: null, prochaine: t(50),
};
const VIDE = { faites: [], en_retard: [], a_trier: [], semaine: [], revues: [REVUE], peut_clore: true, programmee: true };

async function ouvrir(page, etat = {}, { contexte = '', clore = null, echec = false } = {}) {
  const suivi = { urls: [], clore: 0, programmer: 0, etat: { ...VIDE, ...etat } };
  await page.clock.setFixedTime(MAINTENANT);
  await page.addInitScript((ctx) => localStorage.setItem('tw-nav-state',
    JSON.stringify({ statuses: ['pending'], context: ctx })), contexte);
  await page.route('**/api/contexts', r => r.fulfill({ json: { success: true, contexts: ['pro'] } }));
  await page.route('**/api/projects', r => r.fulfill({ json: { success: true, projects: [] } }));
  await page.route('**/api/tags', r => r.fulfill({ json: { success: true, tags: [] } }));
  await page.route('**/api/goals*', r => {
    suivi.urls.push(r.request().url());
    return r.fulfill({ json: { goals: [OBJECTIF], illisibles: [] } });
  });
  await page.route('**/api/revue', r => {
    suivi.urls.push(r.request().url());
    return echec ? r.fulfill({ status: 502, json: { detail: 'boum' } }) : r.fulfill({ json: suivi.etat });
  });
  await page.route('**/api/revue/clore', r => {
    suivi.clore++;
    if (clore) return r.fulfill(clore);
    suivi.etat = { ...suivi.etat, revues: [], peut_clore: false };
    return r.fulfill({ json: { closes: 1 } });
  });
  await page.route('**/api/revue/programmer', r => {
    suivi.programmer++;
    suivi.etat = { ...suivi.etat, programmee: true };
    return r.fulfill({ json: { success: true } });
  });
  await page.goto('/revue.html');
  return suivi;
}

test.describe('Revue hebdo', () => {
  test('les étapes sont remplies, avec les cartes communes', async ({ page }) => {
    await ouvrir(page, {
      faites: [t(1, { status: 'completed', end: '20261220T100000Z' }), t(2, { status: 'completed', end: '20261219T100000Z' })],
      en_retard: [t(3, { scheduled: '20261218T090000Z' })], a_trier: [t(4, { estTime: undefined })],
      semaine: [t(5, { scheduled: '20261222T090000Z' })], peut_clore: false,
    });
    await expect(page.locator('#revue-faites')).toContainText('Tâche 1');
    await expect(page.locator('#revue-faites-titre')).toContainText('(2)');
    await expect(page.locator('#revue-en-retard .task-card')).toHaveCount(1);
    await expect(page.locator('#revue-en-retard-titre')).toContainText('(1)');
    await expect(page.locator('#revue-a-trier .task-card')).toHaveCount(1);
    await expect(page.locator('#revue-semaine .task-card')).toHaveCount(1);
    await expect(page.locator('#revue-erreur')).toBeHidden();
  });

  test("l'objectif montre son état comme sur l'accueil", async ({ page }) => {
    await ouvrir(page);
    const carte = page.locator(`#revue-objectifs li[data-uuid="${OBJECTIF.uuid}"]`);
    await expect(carte.locator('.objectif-statut')).toHaveText('À risque');
    await expect(carte.locator('[role="progressbar"]')).toBeVisible();
    await expect(carte.locator('.objectif-avancement')).toHaveText('3 / 8 (attendu 4)');
    await expect(carte.locator('.task-card')).toHaveCount(1);
  });

  test('liens vers le calendrier', async ({ page }) => {
    await ouvrir(page, { en_retard: [t(3)], peut_clore: false });
    await expect(page.locator('#revue-replanifier')).toHaveAttribute('href', /calendar-planner\.html$/);
    await expect(page.locator('#revue-planifier')).toHaveAttribute('href', /calendar-planner\.html$/);
  });

  test('clôture bloquée : bouton inactif et raisons affichées', async ({ page }) => {
    await ouvrir(page, { en_retard: [t(3), t(6)], a_trier: [t(4)], peut_clore: false });
    await expect(page.locator('#revue-clore')).toBeDisabled();
    await expect(page.locator('#revue-blocage')).toContainText('2 tâches en retard');
    await expect(page.locator('#revue-blocage')).toContainText('1 tâche à trier');
  });

  test('clôture : un appel, message, puis plus rien à clore', async ({ page }) => {
    const suivi = await ouvrir(page);
    await expect(page.locator('#revue-clore')).toBeEnabled();
    await page.locator('#revue-clore').click();
    await expect(page.locator('#revue-message')).toContainText('Revue faite');
    await expect(page.locator('#revue-clore')).toBeDisabled();
    await expect(page.locator('#revue-blocage')).toContainText('Aucune revue à clore');
    expect(suivi.clore).toBe(1);
  });

  test('clôture refusée par le serveur : la raison est affichée', async ({ page }) => {
    await ouvrir(page, {}, { clore: { status: 409, json: { detail: 'Il reste 1 tâche en retard' } } });
    await page.locator('#revue-clore').click();
    await expect(page.locator('#revue-erreur')).toContainText('Il reste 1 tâche en retard');
  });

  test('revue jamais programmée : on peut la programmer', async ({ page }) => {
    const suivi = await ouvrir(page, { revues: [], peut_clore: false, programmee: false });
    await page.locator('#revue-programmer').click();
    await expect(page.locator('#revue-programmer')).toBeHidden();
    expect(suivi.programmer).toBe(1);
  });

  test('déjà programmée : pas de bouton pour la programmer', async ({ page }) => {
    await ouvrir(page);
    await expect(page.locator('#revue-clore')).toBeEnabled();
    await expect(page.locator('#revue-programmer')).toBeHidden();
  });

  test('à trier : 20 cartes au plus, le reste est compté', async ({ page }) => {
    await ouvrir(page, { a_trier: Array.from({ length: 23 }, (_, i) => t(100 + i)), peut_clore: false });
    await expect(page.locator('#revue-a-trier .task-card')).toHaveCount(20);
    await expect(page.locator('#revue-a-trier-titre')).toContainText('(23)');
    await expect(page.locator('#revue-a-trier-suite')).toHaveText('et 3 autres');
  });

  test('le contexte de la barre est ignoré', async ({ page }) => {
    const suivi = await ouvrir(page, {}, { contexte: 'pro' });
    await expect(page.locator('#revue-clore')).toBeEnabled();
    expect(suivi.urls.length).toBeGreaterThan(1);
    expect(suivi.urls.filter(u => u.includes('context='))).toEqual([]);
  });

  test('la barre de navigation mène à la revue et la signale comme page active', async ({ page }) => {
    await ouvrir(page);
    await expect(page.locator('a.tw-nav-link.active')).toHaveText('Revue');
    await expect(page.locator('a.tw-nav-link.active')).toHaveAttribute('href', /revue\.html$/);
  });

  test("bouton de clôture inactif : il n'a pas l'air cliquable", async ({ page }) => {
    await ouvrir(page, { en_retard: [t(3)], peut_clore: false });
    await expect(page.locator('#revue-blocage')).toBeVisible();
    await expect(page.locator('#revue-clore')).toHaveCSS('cursor', 'not-allowed');
    expect(Number(await page.locator('#revue-clore').evaluate(b => getComputedStyle(b).opacity))).toBeLessThan(0.7);
  });

  test('après une synchro réussie, la revue se recharge', async ({ page }) => {
    let synchros = 0;
    await page.route('**/api/sync/etat', r => r.fulfill({ json: { success: true,
      data: { configure: true, joignable: true, detail: '', derniere: null } } }));
    await page.route('**/api/sync', r => { synchros++; return r.fulfill({ json: { success: true, data: {} } }); });
    const suivi = await ouvrir(page);
    await expect(page.locator('#revue-en-retard-titre')).toHaveText('En retard (0)');
    suivi.etat = { ...suivi.etat, en_retard: [t(3)], peut_clore: false };
    await page.locator('#tw-sync-btn').click();
    await expect(page.locator('#revue-en-retard-titre')).toHaveText('En retard (1)');
    expect(synchros).toBe(1);
  });

  test('API en échec : erreur visible, clôture impossible', async ({ page }) => {
    await ouvrir(page, {}, { echec: true });
    await expect(page.locator('#revue-erreur')).toContainText('boum');
    await expect(page.locator('#revue-clore')).toBeDisabled();
  });
});
