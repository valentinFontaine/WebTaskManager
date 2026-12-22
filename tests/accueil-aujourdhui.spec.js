// @ts-check
/**
 * Contrat du bloc « Aujourd'hui » de la page d'accueil (accueil.html / accueil.js).
 * Conception : docs/objectifs.md (« Accueil ») ; décisions du 2026-12-21 (note du chantier).
 * Source : GET /api/tasks (tâches en attente), filtrées côté navigateur, dans le fuseau LOCAL.
 * Toute l'API est simulée : aucune base touchée. Horloge fixée au lundi 21/12/2026 10:00, Paris.
 *
 * ## Classement d'une tâche en attente (hors +goal, hors sommeil : wait > maintenant)
 *   Journée = [00:00:00, 23:59:59] locale du jour courant.
 *   - scheduled avant le début de la journée            -> glissée : seulement comptée, même si due aujourd'hui
 *   - scheduled dans la journée                          -> « Aujourd'hui »
 *   - due ≤ fin de la journée (et pas glissée)           -> « Aujourd'hui », avec une mention d'échéance
 *   - sinon                                              -> absente
 *   La tâche de revue hebdo n'a pas de traitement particulier : c'est une tâche comme une autre.
 *
 * ## Sélecteurs (refonte du 2026-12-22 : les tâches sont des TaskCard, task-card.js, comme partout)
 *   #accueil-aujourdhui            : le bloc (toujours présent)
 *   #accueil-aujourdhui-total      : « 3 tâches, 2 h 30 » ; « 1 tâche, 45 min » ;
 *                                    suffixe « , N sans durée » si des tâches n'ont pas d'estTime ;
 *                                    masqué si la liste est vide
 *   #accueil-aujourdhui-vide       : « Rien de prévu aujourd'hui », visible seulement si la liste est vide
 *   #accueil-aujourdhui-liste      : un <li data-uuid> par tâche, triées par scheduled croissant,
 *                                    puis les tâches sans scheduled (échéance seule) par due croissant
 *       .tache-heure    : « HH:MM » locale si scheduled tombe aujourd'hui hors minuit pile, sinon vide
 *       .tache-echeance : présent seulement si due ≤ fin de journée :
 *                         « échéance aujourd'hui » (due dans la journée) ou « échéance dépassée »
 *       .task-card      : la carte commune, avec ses actions (Edit, Done, Start, Stop, Delete).
 *                         Toute action réussie relit /api/tasks et /api/goals ;
 *                         un refus s'affiche dans #accueil-message (classe .erreur).
 *   #accueil-a-replanifier         : lien vers le calendrier (href finissant par calendar-planner.html) :
 *                                    « 1 tâche à replanifier », « 2 tâches à replanifier » ;
 *                                    masqué s'il n'y en a aucune ou si /api/tasks échoue.
 *                                    Aucune liste des glissées sur l'accueil.
 *   #accueil-aujourdhui-erreur     : visible avec le statut HTTP si /api/tasks échoue
 *                                    (les objectifs restent affichés, #accueil-erreur reste masqué)
 *
 * ## Compteurs (décision du 2026-12-22), sur les mêmes tâches de /api/tasks
 *   Toutes les tâches en attente, hors +goal, hors sommeil (wait > maintenant), hors +shopping
 *   (liste de courses, docs/tags.md). « À trier » est un simple nombre (l'écran de tri viendra plus tard) ;
 *   « non planifiées » est un lien vers le calendrier, dont la colonne liste ces mêmes tâches.
 *   #accueil-a-trier         : tâches sans estTime (planifiées ou non) : « 1 à trier », « 6 à trier », « 0 à trier »
 *   #accueil-non-planifiees  : estTime posé, pas de scheduled :
 *                              « 1 estimée non planifiée », « 2 estimées non planifiées », « 0 estimée non planifiée »
 *   Masqués tous deux si /api/tasks échoue.
 */
const { test, expect } = require('@playwright/test');

test.use({ timezoneId: 'Europe/Paris', locale: 'en-US' });
test.describe.configure({ mode: 'parallel' });

// Lundi 21/12/2026 10:00 à Paris = 09:00 UTC. Journée locale = [20/12 23:00Z, 21/12 22:59:59Z].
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

const MATIN = tache({ description: 'Relire le devis', scheduled: '20261221T093000Z', estTime: 'PT45M' });
const MINUIT = tache({ description: 'Appeler le garage', scheduled: '20261220T230000Z', estTime: 'PT1H30M' });
const SOIR = tache({ description: 'Grec : leçon 12', scheduled: '20261221T170000Z' });
const ECHEANCE_JOUR = tache({ description: 'Payer la facture', due: '20261221T220000Z', estTime: 'PT15M' });
const ECHEANCE_PASSEE = tache({ description: 'Renvoyer le formulaire', due: '20261219T230000Z' });
const GLISSEE_ANCIENNE = tache({ description: 'Ranger le garage', scheduled: '20261217T230000Z', estTime: 'PT2H' });
const GLISSEE_VEILLE = tache({ description: 'Courir 5 km', scheduled: '20261220T225959Z',
                               due: '20261221T120000Z' });
const DEMAIN = tache({ description: 'Demain à 00:30', scheduled: '20261221T233000Z' });
const LOIN = tache({ description: 'Sans date proche', due: '20270115T230000Z' });
const SANS_DATE = tache({ description: 'En vrac' });
const OBJECTIF = tache({ description: 'Objectif du jour', tags: ['goal'], scheduled: '20261221T080000Z' });
const EN_SOMMEIL = tache({ description: 'En sommeil', scheduled: '20261221T100000Z', wait: '20261223T000000Z' });

const TOUTES = [LOIN, SOIR, ECHEANCE_PASSEE, GLISSEE_VEILLE, MATIN, SANS_DATE, OBJECTIF,
                ECHEANCE_JOUR, DEMAIN, GLISSEE_ANCIENNE, EN_SOMMEIL, MINUIT];

/** /api/tasks renvoie successivement les jeux donnés (le dernier se répète). */
async function simuler(page, { suites = [TOUTES], echec = false } = {}) {
  const etat = { taches: 0, goals: 0, dones: [] };
  await page.clock.setFixedTime(MAINTENANT);
  await page.route('**/api/goals', (route) => {
    etat.goals++;
    return route.fulfill({ json: { goals: [], illisibles: [] } });
  });
  await page.route('**/api/tasks*', (route) => {
    if (echec) return route.fulfill({ status: 500, json: { detail: 'boum' } });
    const tasks = suites[Math.min(etat.taches, suites.length - 1)];
    etat.taches++;
    return route.fulfill({ json: { success: true, tasks } });
  });
  await page.route('**/api/task/*/done', (route) => {
    etat.dones.push(route.request().url().split('/').slice(-2)[0]);
    return route.fulfill({ json: { success: true } });
  });
  await page.route('**/api/projects', (route) => route.fulfill({ json: { success: true, projects: [] } }));
  await page.route('**/api/contexts', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/tags', (route) => route.fulfill({ json: { success: true, tags: [] } }));
  return etat;
}

async function ouvrir(page) {
  await page.goto('/accueil.html');
  await expect(page.locator('#accueil-aujourdhui')).toBeAttached();
}

const jour = (page) => page.locator('#accueil-aujourdhui-liste li');
const replanifier = (page) => page.locator('#accueil-a-replanifier');
const li = (page, liste, t) => page.locator(`#${liste} li[data-uuid="${t.uuid}"]`);
async function agir(ligne, action) {
  await ligne.locator('.dropdown-expand').click();
  await ligne.locator('.task-' + action).click();
}

test.describe("Accueil : bloc « Aujourd'hui »", () => {
  test('classement : aujourd’hui, puis échéances, dans l’ordre', async ({ page }) => {
    const etat = await simuler(page);
    await ouvrir(page);
    await expect(jour(page)).toHaveCount(5);
    const uuids = await jour(page).evaluateAll((els) => els.map((e) => e.getAttribute('data-uuid')));
    expect(uuids).toEqual([MINUIT, MATIN, SOIR, ECHEANCE_PASSEE, ECHEANCE_JOUR].map((t) => t.uuid));
    expect(etat.taches).toBeGreaterThan(0);
  });

  test('exclues : demain (fuseau local), lointaines, sans date, +goal, en sommeil', async ({ page }) => {
    await simuler(page);
    await ouvrir(page);
    await expect(jour(page)).toHaveCount(5);
    for (const t of [DEMAIN, LOIN, SANS_DATE, OBJECTIF, EN_SOMMEIL]) {
      await expect(page.locator(`li[data-uuid="${t.uuid}"]`)).toHaveCount(0);
    }
  });

  test('heure locale, vide à minuit pile ou sans scheduled', async ({ page }) => {
    await simuler(page);
    await ouvrir(page);
    await expect(li(page, 'accueil-aujourdhui-liste', MATIN).locator('.tache-heure')).toHaveText('10:30');
    await expect(li(page, 'accueil-aujourdhui-liste', SOIR).locator('.tache-heure')).toHaveText('18:00');
    await expect(li(page, 'accueil-aujourdhui-liste', MINUIT).locator('.tache-heure')).toHaveText('');
    await expect(li(page, 'accueil-aujourdhui-liste', ECHEANCE_JOUR).locator('.tache-heure')).toHaveText('');
  });

  test('chaque tâche est une TaskCard : description et durée', async ({ page }) => {
    await simuler(page);
    await ouvrir(page);
    await expect(jour(page).locator('.task-card')).toHaveCount(5);
    const matin = li(page, 'accueil-aujourdhui-liste', MATIN);
    await expect(matin.locator('.task-description')).toHaveText(MATIN.description);
    await matin.locator('.dropdown-expand').click();
    await expect(matin.locator('.task-footer')).toBeVisible();
    await expect(matin.locator('[name="duration"]')).toHaveText('45min');
  });

  test('mention d’échéance : aujourd’hui ou dépassée, absente sinon', async ({ page }) => {
    await simuler(page);
    await ouvrir(page);
    await expect(li(page, 'accueil-aujourdhui-liste', ECHEANCE_JOUR).locator('.tache-echeance'))
      .toHaveText("échéance aujourd'hui");
    await expect(li(page, 'accueil-aujourdhui-liste', ECHEANCE_PASSEE).locator('.tache-echeance'))
      .toHaveText('échéance dépassée');
    await expect(li(page, 'accueil-aujourdhui-liste', MATIN).locator('.tache-echeance')).toHaveCount(0);
  });

  test('total : nombre, durée cumulée, tâches sans durée', async ({ page }) => {
    await simuler(page);
    await ouvrir(page);
    // 45 + 90 + 15 = 150 min ; SOIR et ECHEANCE_PASSEE sans estTime.
    await expect(page.locator('#accueil-aujourdhui-total')).toHaveText('5 tâches, 2 h 30, 2 sans durée');
    await expect(page.locator('#accueil-aujourdhui-vide')).toBeHidden();
  });

  test('total au singulier, sans suffixe', async ({ page }) => {
    await simuler(page, { suites: [[MATIN]] });
    await ouvrir(page);
    await expect(page.locator('#accueil-aujourdhui-total')).toHaveText('1 tâche, 45 min');
  });

  test('glissées : un compteur qui mène au calendrier, aucune liste', async ({ page }) => {
    await simuler(page);
    await ouvrir(page);
    await expect(replanifier(page)).toHaveText('2 tâches à replanifier');
    await expect(replanifier(page)).toHaveAttribute('href', /calendar-planner\.html$/);
    for (const t of [GLISSEE_ANCIENNE, GLISSEE_VEILLE]) {
      await expect(page.locator(`li[data-uuid="${t.uuid}"]`)).toHaveCount(0);
    }
    await replanifier(page).click();
    await expect(page).toHaveURL(/calendar-planner\.html$/);
  });

  test('une seule glissée : singulier', async ({ page }) => {
    await simuler(page, { suites: [[GLISSEE_VEILLE]] });
    await ouvrir(page);
    await expect(replanifier(page)).toHaveText('1 tâche à replanifier');
  });

  test('rien de prévu : message, total et compteur à replanifier masqués', async ({ page }) => {
    await simuler(page, { suites: [[LOIN, SANS_DATE]] });
    await ouvrir(page);
    await expect(page.locator('#accueil-aujourdhui-vide')).toBeVisible();
    await expect(page.locator('#accueil-aujourdhui-vide')).toHaveText("Rien de prévu aujourd'hui");
    await expect(page.locator('#accueil-aujourdhui-total')).toBeHidden();
    await expect(replanifier(page)).toBeHidden();
    await expect(jour(page)).toHaveCount(0);
  });

  test('Edit : popup d’édition remplie', async ({ page }) => {
    const erreurs = [];
    page.on('pageerror', (e) => erreurs.push(e));
    await simuler(page);
    await ouvrir(page);
    await agir(li(page, 'accueil-aujourdhui-liste', MATIN), 'edit');
    await expect(page.locator('#task-editor-description')).toBeVisible();
    await expect(page.locator('#task-editor-description')).toHaveValue(MATIN.description);
    expect(erreurs).toEqual([]);
  });

  test('Done refusé : raison affichée en erreur, la tâche reste', async ({ page }) => {
    await simuler(page);
    await page.route('**/api/task/*/done', (route) =>
      route.fulfill({ json: { success: false, message: 'Taskwarrior a refusé' } }));
    await ouvrir(page);
    await agir(li(page, 'accueil-aujourdhui-liste', MATIN), 'done');
    await expect(page.locator('#accueil-message')).toContainText('Taskwarrior a refusé');
    await expect(page.locator('#accueil-message')).toHaveClass(/erreur/);
    await expect(jour(page)).toHaveCount(5);
  });

  test('Done : termine la tâche une seule fois, relit tâches et objectifs', async ({ page }) => {
    const apres = TOUTES.filter((t) => t !== MATIN);
    const etat = await simuler(page, { suites: [TOUTES, apres] });
    await ouvrir(page);
    await expect(jour(page)).toHaveCount(5);
    const goalsAvant = etat.goals;
    await agir(li(page, 'accueil-aujourdhui-liste', MATIN), 'done');
    await expect(jour(page)).toHaveCount(4);
    expect(etat.dones).toEqual([MATIN.uuid]);
    await expect(page.locator('#accueil-message')).toBeVisible();
    await expect(page.locator('#accueil-message')).not.toHaveClass(/erreur/);
    await expect.poll(() => etat.goals).toBeGreaterThan(goalsAvant);
  });

  test('échec de /api/tasks : erreur dans le bloc, objectifs intacts', async ({ page }) => {
    await simuler(page, { echec: true });
    await ouvrir(page);
    await expect(page.locator('#accueil-aujourdhui-erreur')).toBeVisible();
    await expect(page.locator('#accueil-aujourdhui-erreur')).toContainText('500');
    await expect(page.locator('#accueil-erreur')).toBeHidden();
    await expect(page.locator('#accueil-vide')).toBeVisible();
  });
});

test.describe("Accueil : compteurs « à trier » et « estimées non planifiées »", () => {
  test('comptés sur toutes les tâches, hors +goal et sommeil', async ({ page }) => {
    await simuler(page);
    await ouvrir(page);
    // Sans estTime : LOIN, SOIR, ECHEANCE_PASSEE, GLISSEE_VEILLE, SANS_DATE, DEMAIN (OBJECTIF, EN_SOMMEIL exclues).
    await expect(page.locator('#accueil-a-trier')).toHaveText('6 à trier');
    // estTime sans scheduled : ECHEANCE_JOUR.
    await expect(page.locator('#accueil-non-planifiees')).toHaveText('1 estimée non planifiée');
    await expect(page.locator('a#accueil-non-planifiees')).toHaveAttribute('href', /calendar-planner\.html$/);
  });

  test('+shopping exclues, pluriel', async ({ page }) => {
    const lait = tache({ description: 'Lait', tags: ['shopping'] });
    const piles = tache({ description: 'Piles', tags: ['shopping'], estTime: 'PT10M' });
    const plans = tache({ description: 'Relire les plans', estTime: 'PT1H' });
    const devis = tache({ description: 'Devis toiture', estTime: 'PT30M', due: '20270110T230000Z' });
    const vrac = tache({ description: 'Idée en vrac' });
    await simuler(page, { suites: [[lait, piles, plans, devis, vrac]] });
    await ouvrir(page);
    await expect(page.locator('#accueil-a-trier')).toHaveText('1 à trier');
    await expect(page.locator('#accueil-non-planifiees')).toHaveText('2 estimées non planifiées');
  });

  test('aucune : zéro affiché', async ({ page }) => {
    await simuler(page, { suites: [[MATIN]] });
    await ouvrir(page);
    await expect(page.locator('#accueil-a-trier')).toHaveText('0 à trier');
    await expect(page.locator('#accueil-non-planifiees')).toHaveText('0 estimée non planifiée');
  });

  test('recomptés après une clôture', async ({ page }) => {
    await simuler(page, { suites: [TOUTES, TOUTES.filter((t) => t !== SOIR)] });
    await ouvrir(page);
    await expect(page.locator('#accueil-a-trier')).toHaveText('6 à trier');
    await agir(li(page, 'accueil-aujourdhui-liste', SOIR), 'done');
    await expect(page.locator('#accueil-a-trier')).toHaveText('5 à trier');
  });

  test('échec de /api/tasks : compteurs masqués', async ({ page }) => {
    await simuler(page, { echec: true });
    await ouvrir(page);
    await expect(page.locator('#accueil-aujourdhui-erreur')).toBeVisible();
    await expect(page.locator('#accueil-a-trier')).toBeHidden();
    await expect(page.locator('#accueil-non-planifiees')).toBeHidden();
    await expect(replanifier(page)).toBeHidden();
  });
});
