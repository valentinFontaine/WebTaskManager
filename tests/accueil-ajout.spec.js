// @ts-check
const { test, expect } = require('@playwright/test');

/**
 * Contrat : ajout rapide sur l'accueil (chantier objectifs, décidé le 2026-12-22).
 *
 * - Un champ texte `#accueil-ajout`, toujours visible. Entrée crée la tâche avec la
 *   description seule (POST /api/task/add `{description}`), sans popup : aucune friction.
 *   Le rattachement reste possible par le « + » de la barre nav (popup complète).
 * - Après un ajout réussi : le champ est vidé et l'accueil se recharge (tâches et objectifs),
 *   donc la nouvelle tâche, sans durée, compte « à trier ».
 * - Texte vide ou blanc : rien n'est envoyé.
 * - Échec (HTTP ou `success: false`) : message visible, le texte reste dans le champ.
 * - Deux Entrée rapprochées : une seule création (pas de doublon).
 * - Un ajout par le « + » de la barre nav (événement `tw-task-added`) recharge aussi l'accueil.
 *
 * Tout est simulé (page.route) : aucune base Taskwarrior n'est touchée.
 */

const MAINTENANT = new Date('2026-12-21T09:00:00+01:00');

function tache(champs) {
  return {
    uuid: champs.uuid, id: 1, description: champs.description, status: 'pending',
    project: 'Perso', tags: [], urgency: 1, entry: '20261201T100000Z', ...champs,
  };
}
const EXISTANTE = tache({ uuid: 'aaaaaaaa-0000-0000-0000-000000000001', description: 'Existante' });
const NOUVELLE = tache({ uuid: 'aaaaaaaa-0000-0000-0000-000000000002', description: 'Appeler le garagiste' });

async function simuler(page, { reponseAjout = { success: true, task: NOUVELLE }, statutAjout = 200, delaiAjout = 0 } = {}) {
  const etat = { taches: 0, goals: 0, ajouts: [] };
  await page.clock.setFixedTime(MAINTENANT);
  await page.route('**/api/goals', (route) => {
    etat.goals++;
    return route.fulfill({ json: { goals: [], illisibles: [] } });
  });
  await page.route('**/api/tasks*', (route) => {
    etat.taches++;
    const tasks = etat.ajouts.length ? [EXISTANTE, NOUVELLE] : [EXISTANTE];
    return route.fulfill({ json: { success: true, tasks } });
  });
  await page.route('**/api/task/add', async (route) => {
    etat.ajouts.push(route.request().postDataJSON());
    if (delaiAjout) await new Promise((r) => setTimeout(r, delaiAjout));
    return route.fulfill({ status: statutAjout, json: reponseAjout });
  });
  await page.route('**/api/projects', (route) => route.fulfill({ json: { success: true, projects: [] } }));
  await page.route('**/api/contexts', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/tags', (route) => route.fulfill({ json: { success: true, tags: [] } }));
  return etat;
}

async function ouvrir(page) {
  await page.goto('/accueil.html');
  await expect(page.locator('#accueil-a-trier')).toHaveText('1 à trier');
}

const champ = (page) => page.locator('#accueil-ajout');

test.describe('Accueil : ajout rapide', () => {
  test('Entrée crée la tâche avec la description seule, vide le champ, recharge', async ({ page }) => {
    const etat = await simuler(page);
    await ouvrir(page);
    const avant = { taches: etat.taches, goals: etat.goals };

    await expect(champ(page)).toBeVisible();
    await champ(page).fill('Appeler le garagiste');
    await champ(page).press('Enter');

    await expect(page.locator('#accueil-a-trier')).toHaveText('2 à trier');
    expect(etat.ajouts).toEqual([{ description: 'Appeler le garagiste' }]);
    await expect(champ(page)).toHaveValue('');
    expect(etat.taches).toBeGreaterThan(avant.taches);
    expect(etat.goals).toBeGreaterThan(avant.goals);
    await expect(page.locator('#accueil-ajout-erreur')).toBeHidden();
  });

  test('accents et espaces de bord : texte envoyé tel quel, rogné', async ({ page }) => {
    const etat = await simuler(page);
    await ouvrir(page);
    await champ(page).fill('  Réserver la salle d’été  ');
    await champ(page).press('Enter');
    await expect(champ(page)).toHaveValue('');
    expect(etat.ajouts).toEqual([{ description: 'Réserver la salle d’été' }]);
  });

  test('texte vide ou blanc : rien n’est envoyé', async ({ page }) => {
    const etat = await simuler(page);
    await ouvrir(page);
    await champ(page).press('Enter');
    await champ(page).fill('   ');
    await champ(page).press('Enter');
    await page.waitForTimeout(200);
    expect(etat.ajouts).toHaveLength(0);
  });

  test('échec success:false : message visible, texte conservé', async ({ page }) => {
    const etat = await simuler(page, { reponseAjout: { success: false, error: 'task: refusé' } });
    await ouvrir(page);
    await champ(page).fill('Tâche refusée');
    await champ(page).press('Enter');
    await expect(page.locator('#accueil-ajout-erreur')).toBeVisible();
    await expect(page.locator('#accueil-ajout-erreur')).toContainText('task: refusé');
    await expect(champ(page)).toHaveValue('Tâche refusée');
    expect(etat.ajouts).toHaveLength(1);
  });

  test('échec HTTP : message visible, texte conservé ; un ajout réussi l’efface', async ({ page }) => {
    let statut = 500;
    const etat = await simuler(page);
    await page.route('**/api/task/add', (route) => {
      etat.ajouts.push(route.request().postDataJSON());
      return statut === 500
        ? route.fulfill({ status: 500, json: { detail: 'boum' } })
        : route.fulfill({ json: { success: true, task: NOUVELLE } });
    });
    await ouvrir(page);
    await champ(page).fill('Tâche en panne');
    await champ(page).press('Enter');
    await expect(page.locator('#accueil-ajout-erreur')).toBeVisible();
    await expect(champ(page)).toHaveValue('Tâche en panne');

    statut = 200;
    await champ(page).press('Enter');
    await expect(champ(page)).toHaveValue('');
    await expect(page.locator('#accueil-ajout-erreur')).toBeHidden();
  });

  test('deux Entrée rapprochées : une seule création', async ({ page }) => {
    const etat = await simuler(page, { delaiAjout: 400 });
    await ouvrir(page);
    await champ(page).fill('Une seule fois');
    await champ(page).press('Enter');
    await champ(page).press('Enter');
    await expect(champ(page)).toHaveValue('');
    expect(etat.ajouts).toHaveLength(1);
  });

  test('ajout par le « + » de la barre nav (tw-task-added) : l’accueil se recharge', async ({ page }) => {
    const etat = await simuler(page);
    await ouvrir(page);
    const avant = { taches: etat.taches, goals: etat.goals };
    // Simule la création par la popup générique de nav.js, qui émet cet événement.
    etat.ajouts.push({ description: NOUVELLE.description });
    await page.evaluate((t) => document.dispatchEvent(new CustomEvent('tw-task-added', { detail: t })), NOUVELLE);
    await expect(page.locator('#accueil-a-trier')).toHaveText('2 à trier');
    expect(etat.taches).toBeGreaterThan(avant.taches);
    expect(etat.goals).toBeGreaterThan(avant.goals);
  });
});
