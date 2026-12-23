// @ts-check
/**
 * Bouton « Synchroniser » de la barre de nav (etape 3 du chantier
 * synchro-taskchampion). Entierement stubbe : aucune synchro reelle.
 *
 * Forme des routes (contrat pytest : test_sync_route.py) :
 *   GET  /api/sync/etat -> {success, data: {configure, joignable, detail,
 *                           derniere: null | {quand, succes, message}}}
 *   POST /api/sync      -> {success: true, data: {...}}
 *                        | {success: false, error, data: {reprise}}
 *                        | 409 {detail}
 *
 * Contrat de l'interface (nav.js, donc toutes les pages) :
 *   - #tw-sync-btn dans la barre de nav, a droite. Masque si `configure` est
 *     faux : la prod sans serveur de synchro ne voit rien changer.
 *   - #tw-sync-btn porte `data-etat` : 'pret' (joignable), 'absent' (non
 *     joignable, le bouton reste cliquable : l'erreur dira pourquoi),
 *     'en-cours' (bouton desactive), 'ok', 'erreur'.
 *   - #tw-sync-etat : texte court visible a cote du bouton (« Synchro HH:MM »
 *     apres succes, « Échec synchro » apres echec) ; son `title` porte le message
 *     complet (detail, ou erreur de wtm).
 *   - Apres un succes, nav emet 'tw-filter-change' : la page recharge ses taches.
 *   - Un echec qui demande une reprise affiche « wtm reprise » dans le title.
 */
const { test, expect } = require('@playwright/test');

function etat(over = {}) {
  return { success: true, data: { configure: true, joignable: true,
    detail: 'telephone 11e975f0', derniere: null, ...over } };
}

async function preparer(page, { etatSync = etat(), reponse, delai = 0 } = {}) {
  const vus = { etat: 0, sync: 0, taches: 0 };
  await page.route('**/api/sync/etat', async route => {
    vus.etat++;
    await route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify(etatSync) });
  });
  await page.route('**/api/sync', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    vus.sync++;
    if (delai) await new Promise(r => setTimeout(r, delai));
    const r = reponse || { status: 200, body: { success: true,
      data: { base: 'X/data', telephone: '11e975f0', port: 10222, sortie: '' } } };
    await route.fulfill({ status: r.status, contentType: 'application/json',
      body: JSON.stringify(r.body) });
  });
  await page.route('**/api/tasks?*', async route => {
    vus.taches++;
    await route.continue();
  });
  return vus;
}

test.describe('bouton Synchroniser', () => {
  test.describe.configure({ mode: 'parallel' });

  for (const chemin of ['/', '/kanban.html', '/calendar-planner.html']) {
    test(`present et pret sur ${chemin}`, async ({ page }) => {
      const vus = await preparer(page);
      await page.goto(chemin);
      const btn = page.locator('#tw-sync-btn');
      await expect(btn).toBeVisible();
      await expect(btn).toHaveAttribute('data-etat', 'pret');
      expect(vus.etat).toBeGreaterThan(0);
    });
  }

  test('masque quand aucun serveur n est configure', async ({ page }) => {
    const vus = await preparer(page, { etatSync: etat({ configure: false, joignable: false,
      detail: 'aucun serveur configure' }) });
    await page.goto('/');
    await expect.poll(() => vus.etat).toBeGreaterThan(0);
    await expect(page.locator('#tw-sync-btn')).toBeHidden();
  });

  test('telephone absent : signale mais cliquable', async ({ page }) => {
    await preparer(page, { etatSync: etat({ joignable: false,
      detail: 'aucun telephone en etat device (adb devices)' }) });
    await page.goto('/');
    const btn = page.locator('#tw-sync-btn');
    await expect(btn).toHaveAttribute('data-etat', 'absent');
    await expect(btn).toBeEnabled();
    await expect(page.locator('#tw-sync-etat')).toHaveAttribute('title', /aucun telephone/);
  });

  test('derniere synchro affichee au chargement', async ({ page }) => {
    await preparer(page, { etatSync: etat({ derniere: {
      quand: '2026-12-21T14:05:00', succes: true, message: 'Sync successful.' } }) });
    await page.goto('/');
    await expect(page.locator('#tw-sync-etat')).toContainText('14:05');
  });

  test('succes : un seul POST meme sur double clic, puis rechargement des taches',
    async ({ page }) => {
      const vus = await preparer(page, { delai: 400 });
      await page.goto('/index.html');
      await expect.poll(() => vus.taches).toBeGreaterThan(0);
      const tachesAvant = vus.taches;
      const btn = page.locator('#tw-sync-btn');
      await btn.click();
      await expect(btn).toHaveAttribute('data-etat', 'en-cours');
      await expect(btn).toBeDisabled();
      await btn.click({ force: true });
      await expect(btn).toHaveAttribute('data-etat', 'ok');
      await expect(btn).toBeEnabled();
      expect(vus.sync).toBe(1);
      await expect(page.locator('#tw-sync-etat')).toContainText(/Synchro \d\d:\d\d/);
      await expect.poll(() => vus.taches).toBeGreaterThan(tachesAvant);
    });

  test('echec : message de wtm visible, rien recharge', async ({ page }) => {
    const vus = await preparer(page, { reponse: { status: 200, body: {
      success: false, error: 'telephone non autorise : accepter la cle USB sur le telephone',
      data: { reprise: false } } } });
    await page.goto('/index.html');
    await expect.poll(() => vus.taches).toBeGreaterThan(0);
    const tachesAvant = vus.taches;
    await page.locator('#tw-sync-btn').click();
    await expect(page.locator('#tw-sync-btn')).toHaveAttribute('data-etat', 'erreur');
    const msg = page.locator('#tw-sync-etat');
    await expect(msg).toContainText('Échec synchro');
    await expect(msg).toHaveAttribute('title', /non autorise/);
    expect(vus.sync).toBe(1);
    await page.waitForTimeout(300);
    expect(vus.taches).toBe(tachesAvant);
  });

  test('pair en avance : oriente vers wtm reprise', async ({ page }) => {
    await preparer(page, { reponse: { status: 200, body: {
      success: false, error: 'pair plus avance que le serveur : lancer `wtm reprise` (410 Gone)',
      data: { reprise: true } } } });
    await page.goto('/');
    await page.locator('#tw-sync-btn').click();
    await expect(page.locator('#tw-sync-btn')).toHaveAttribute('data-etat', 'erreur');
    await expect(page.locator('#tw-sync-etat')).toHaveAttribute('title', /wtm reprise/);
  });

  test('refus 409 : le detail du serveur est affiche', async ({ page }) => {
    await preparer(page, { reponse: { status: 409, body: {
      detail: 'Une synchronisation est déjà en cours.' } } });
    await page.goto('/');
    await page.locator('#tw-sync-btn').click();
    await expect(page.locator('#tw-sync-btn')).toHaveAttribute('data-etat', 'erreur');
    await expect(page.locator('#tw-sync-etat')).toHaveAttribute('title', /déjà en cours/);
  });
});
