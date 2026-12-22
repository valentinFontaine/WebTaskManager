// @ts-check
const { test, expect } = require('@playwright/test');

/**
 * Contrat : l'accueil suit le contexte de la barre nav (chantier objectifs, décidé le 2026-12-22).
 *
 * - La bascule « tout / contextes actifs » est le sélecteur de contexte de nav.js (All = tout).
 * - Contexte actif : /api/tasks?context=<nom> (bloc Aujourd'hui, compteurs) et
 *   /api/goals?context=<nom> (objectifs, filtrés côté serveur par leurs tags, comme toute tâche).
 * - All : aucun paramètre `context`.
 * - Exception : le bandeau « Revue hebdo » ignore le contexte (requête dédiée
 *   /api/tasks?status=pending, contrat tests/accueil-revue.spec.js) ; elle n'est pas comptée ici.
 * - Changer de contexte dans la barre recharge l'accueil ; un changement `clientOnly`
 *   (filtres projet/tags de la barre) ne le recharge pas.
 *
 * Tout est simulé (page.route) : aucune base Taskwarrior n'est touchée.
 */

const MAINTENANT = new Date('2026-12-21T09:00:00+01:00');

function objectif(uuid, phrase) {
  return {
    uuid, phrase, projet: 'Perso', nature: 'deliverable', cible: null, tolerance: null,
    debut: '20261231T230000Z', fin: '20270331T215959Z', creneaux: [], tags: [],
    statut: { statut: 'non_calcule' }, prochaine: null,
  };
}
const PRO = objectif('11111111-1111-4111-8111-111111111111', 'Livrer SRMix US');
const PERSO = objectif('22222222-2222-4222-8222-222222222222', 'Carreler la salle de bain');

function tache(uuid, description, tags) {
  return {
    uuid, id: 1, description, status: 'pending', project: 'X', tags, urgency: 1,
    entry: '20261201T100000Z',
  };
}
const TACHES = {
  pro: [tache('aaaaaaaa-0000-0000-0000-000000000001', 'Appeler le client', ['pro'])],
  perso: [tache('aaaaaaaa-0000-0000-0000-000000000002', 'Acheter du joint', ['perso']),
    tache('aaaaaaaa-0000-0000-0000-000000000003', 'Rappeler mamy', ['perso'])],
};

async function simuler(page, { contexte = '' } = {}) {
  const etat = { goals: [], taches: [] };
  await page.clock.setFixedTime(MAINTENANT);
  await page.addInitScript((ctx) => {
    if (!sessionStorage.getItem('init-fait')) {
      localStorage.setItem('tw-nav-state', JSON.stringify({ statuses: ['pending'], context: ctx }));
      sessionStorage.setItem('init-fait', '1');
    }
  }, contexte);
  await page.route('**/api/goals*', (route) => {
    const ctx = new URL(route.request().url()).searchParams.get('context');
    etat.goals.push(ctx);
    const goals = ctx === 'pro' ? [PRO] : ctx === 'perso' ? [PERSO] : [PRO, PERSO];
    return route.fulfill({ json: { goals, illisibles: [] } });
  });
  await page.route('**/api/tasks*', (route) => {
    const url = new URL(route.request().url());
    const ctx = url.searchParams.get('context');
    if (!url.searchParams.has('status')) etat.taches.push(ctx);
    const tasks = ctx ? TACHES[ctx] : [...TACHES.pro, ...TACHES.perso];
    return route.fulfill({ json: { success: true, tasks } });
  });
  await page.route('**/api/contexts', (route) =>
    route.fulfill({ json: { success: true, contexts: ['pro', 'perso'] } }));
  await page.route('**/api/projects', (route) => route.fulfill({ json: { success: true, projects: [] } }));
  await page.route('**/api/tags', (route) => route.fulfill({ json: { success: true, tags: [] } }));
  return etat;
}

const phrases = (page) => page.locator('#accueil-objectifs .objectif-phrase');
const aTrier = (page) => page.locator('#accueil-a-trier');

test.describe('Accueil : contexte de la barre nav', () => {
  test('contexte actif au chargement : tâches et objectifs demandés avec ce contexte', async ({ page }) => {
    const etat = await simuler(page, { contexte: 'perso' });
    await page.goto('/accueil.html');
    await expect(phrases(page)).toHaveText(['Carreler la salle de bain']);
    await expect(aTrier(page)).toHaveText('2 à trier');
    expect(etat.goals.length).toBeGreaterThan(0);
    expect(etat.goals.every((c) => c === 'perso')).toBe(true);
    expect(etat.taches.every((c) => c === 'perso')).toBe(true);
    await expect(page.locator('#accueil-erreur')).toBeHidden();
  });

  test('All : aucun paramètre context, tout est affiché', async ({ page }) => {
    const etat = await simuler(page, { contexte: '' });
    await page.goto('/accueil.html');
    await expect(phrases(page)).toHaveText(['Livrer SRMix US', 'Carreler la salle de bain']);
    await expect(aTrier(page)).toHaveText('3 à trier');
    expect(etat.goals.every((c) => c === null)).toBe(true);
    expect(etat.taches.every((c) => c === null)).toBe(true);
  });

  test('changer de contexte dans la barre recharge l’accueil', async ({ page }) => {
    const etat = await simuler(page, { contexte: 'perso' });
    await page.goto('/accueil.html');
    await expect(phrases(page)).toHaveText(['Carreler la salle de bain']);

    await page.locator('.tw-ctx-btn[data-ctx="pro"]').click();
    await expect(phrases(page)).toHaveText(['Livrer SRMix US']);
    await expect(aTrier(page)).toHaveText('1 à trier');
    expect(etat.goals).toContain('pro');
    expect(etat.taches).toContain('pro');

    await page.locator('.tw-ctx-btn[data-ctx=""]').click();
    await expect(phrases(page)).toHaveText(['Livrer SRMix US', 'Carreler la salle de bain']);
    await expect(aTrier(page)).toHaveText('3 à trier');
  });

  test('changement clientOnly (filtres projet/tags) : pas de rechargement', async ({ page }) => {
    const etat = await simuler(page, { contexte: 'perso' });
    await page.goto('/accueil.html');
    await expect(phrases(page)).toHaveText(['Carreler la salle de bain']);
    const avant = { goals: etat.goals.length, taches: etat.taches.length };
    await page.evaluate(() => window.twNav.setState({ project: 'X' }, { clientOnly: true }));
    await page.waitForTimeout(300);
    expect(etat.goals.length).toBe(avant.goals);
    expect(etat.taches.length).toBe(avant.taches);
  });
});
