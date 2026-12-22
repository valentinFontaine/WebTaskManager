// @ts-check
const { test, expect } = require('@playwright/test');

/**
 * Contrat : écran « Vue d'ensemble » (vue-ensemble.html), calculé par GET /api/vue-ensemble.
 * Le calcul est couvert par test_vue_ensemble.py ; ici, l'affichage et les paramètres envoyés.
 *
 * - Projets à bulles (champ-projets.js) : un paramètre `projet` par bulle, retenu en localStorage.
 * - Bout de chaîne (#vue-cible) : paramètre `cible` ; changer de projets l'oublie.
 * - Contexte de la barre nav : paramètre `context` ; un changement clientOnly ne recharge rien.
 * - Clic sur une barre de la frise : curseur « et si » sur cette étape → `essai=uuid:jours`.
 * - Une réponse tardive ne remplace jamais une réponse plus récente.
 * - Une erreur se voit, et n'est pas confondue avec « rien à faire ».
 *
 * Tout est simulé (page.route) : aucune base Taskwarrior n'est touchée.
 */

const OUTIL = '11111111-1111-4111-8111-111111111111';
const MONTAGE = '22222222-2222-4222-8222-222222222222';
const MOTEUR = '33333333-3333-4333-8333-333333333333';
const LISTE = '44444444-4444-4444-8444-444444444444';

function etape(uuid, description, plus = {}) {
  return {
    uuid, id: 1, description, project: 'NPD.US', genre: 'moi', qui: 'Moi', jours: 7,
    debut: 21, fin: 28, date_debut: '2027-01-12', date_fin: '2027-01-19',
    sans_duree: false, essai: false, ...plus,
  };
}
const etapeOutil = (jours = 21) => etape(OUTIL, 'Concevoir <b>outillage</b>', {
  genre: 'interne', qui: 'Méthodes', jours, debut: 0, fin: jours,
  date_debut: '2026-12-22', date_fin: '2027-01-12',
});

function vue({ jours = 21, plus = {} } = {}) {
  const fin = jours + 7;
  const date_fin = new Date(Date.UTC(2026, 11, 22 + fin)).toISOString().slice(0, 10);
  const montage = etape(MONTAGE, 'Monter le proto', { debut: jours, fin, date_fin });
  return {
    date: '2026-12-22',
    indicateurs: {
      restantes: 99, faites: 61, heures: 57.4, sans_duree: 3, datees: 26, depassees: 22, intenables: 1,
    },
    projets: [
      { nom: 'NPD.US', direct: false, restantes: 60, faites: 20, heures: 40, sans_duree: 3, datees: 2, depassees: 1, date_fin: '2027-01-19' },
      { nom: 'NPD', direct: true, restantes: 39, faites: 41, heures: 17.4, sans_duree: 0, datees: 0, depassees: 0, date_fin: null },
    ],
    cible: { ...montage, due: '2027-01-15' },
    cibles: [
      { uuid: MONTAGE, description: 'Monter le proto', project: 'NPD.US', date_fin: '2027-01-19', finale: true },
      { uuid: OUTIL, description: 'Concevoir outillage', project: 'NPD.US', date_fin: '2027-01-12', finale: false },
    ],
    critique: [etapeOutil(jours), montage],
    branches: [{
      marge: 12.6, vers: MONTAGE, vers_description: 'Monter le proto',
      etapes: [etape(MOTEUR, 'Fabriquer le moteur', { genre: 'fournisseur', qui: 'Fournisseur', debut: 0, fin: 8.4, jours: 8.4 })],
    }],
    en_main: [{ ...etapeOutil(jours), critique: true, commencee: false }],
    debloquent: [{ uuid: LISTE, id: 4, description: 'Envoyer la liste', project: 'NPD.US', genre: 'moi', qui: 'Moi', nombre: 24, minutes: 30, critique: false }],
    intenables: [{ ...etape(MONTAGE, 'Monter le proto'), date_voulue: '2027-01-15', date_possible: '2027-01-19', retard: 4 }],
    non_ordonnees: 0,
    ...plus,
  };
}

async function simuler(page, repondre = async (route) => route.fulfill({ json: vue() }), { contexte = '' } = {}) {
  /** @type {URLSearchParams[]} */
  const appels = [];
  await page.addInitScript((ctx) => {
    if (sessionStorage.getItem('init-fait')) return;
    localStorage.setItem('tw-nav-state', JSON.stringify({ statuses: ['pending'], context: ctx }));
    sessionStorage.setItem('init-fait', '1');
  }, contexte);
  await page.route('**/api/contexts', (r) => r.fulfill({ json: { success: true, contexts: ['pro', 'perso'] } }));
  await page.route('**/api/projects', (r) => r.fulfill({ json: { success: true, projects: ['NPD', 'NPD.US', 'NPD.MRE'] } }));
  await page.route('**/api/tags', (r) => r.fulfill({ json: { success: true, tags: [] } }));
  await page.route('**/api/vue-ensemble*', (route) => {
    const params = new URL(route.request().url()).searchParams;
    appels.push(params);
    return repondre(route, params, appels.length);
  });
  return appels;
}

const dernier = (appels) => appels[appels.length - 1];

test.describe('Vue d\'ensemble', () => {
  test.describe.configure({ mode: 'parallel' });

  test('le lien de la barre mène à l\'écran et s\'y allume', async ({ page }) => {
    await simuler(page);
    await page.goto('/vue-ensemble.html');
    await expect(page.locator('.tw-nav-link.active')).toHaveText('Vue d\'ensemble');
    await expect(page.locator('.tw-nav-link.active')).toHaveAttribute('href', '/vue-ensemble.html');
  });

  test('indicateurs : fin de la cible, reste, dépassées, intenables', async ({ page }) => {
    await simuler(page);
    await page.goto('/vue-ensemble.html');
    await expect(page.locator('#vue-fin')).toContainText('19 janv. 2027');
    await expect(page.locator('#vue-fin')).toContainText('échéance : 15 janv. 2027');
    await expect(page.locator('#vue-reste')).toContainText('99');
    await expect(page.locator('#vue-reste')).toContainText('57 h');
    await expect(page.locator('#vue-depassees')).toContainText('22 sur 26');
    await expect(page.locator('#vue-intenables')).toContainText('1');
    await expect(page.locator('#vue-limites')).toContainText('3 tâches sans durée');
    await expect(page.locator('#vue-erreur')).toBeHidden();
  });

  test('projets : barre fait/reste, proportionnelle au plus gros', async ({ page }) => {
    await simuler(page);
    await page.goto('/vue-ensemble.html');
    const lignes = page.locator('#vue-projets .vue-projet');
    await expect(lignes).toHaveCount(2);
    await expect(lignes.nth(0)).toContainText('NPD.US');
    await expect(lignes.nth(0)).toContainText('reste 60, dont 40 h moi');
    await expect(lignes.nth(1)).toContainText('NPD (direct)');
    const [f, r] = await lignes.nth(0).locator('.vue-fait, .vue-restant').evaluateAll(
      (els) => els.map((e) => e.getBoundingClientRect().width));
    expect(r / f).toBeGreaterThan(2.7);
    expect(r / f).toBeLessThan(3.3);
  });

  test('frise : étapes critiques dans l\'ordre, branche avec sa marge, texte jamais interprété', async ({ page }) => {
    await simuler(page);
    await page.goto('/vue-ensemble.html');
    const critiques = page.locator('#vue-frise .vue-ligne[data-critique="1"]');
    await expect(critiques).toHaveCount(2);
    await expect(critiques.nth(0)).toContainText('Concevoir <b>outillage</b>');
    await expect(critiques.nth(0).locator('.vue-barre')).toHaveAttribute('data-genre', 'interne');
    await expect(critiques.nth(1)).toContainText('Monter le proto');
    const branche = page.locator('#vue-frise .vue-ligne[data-critique="0"]');
    await expect(branche).toContainText('Fabriquer le moteur');
    await expect(branche).toContainText('marge 12 j');
    // La seconde barre commence où finit la première.
    const a = await critiques.nth(0).locator('.vue-barre').boundingBox();
    const b = await critiques.nth(1).locator('.vue-barre').boundingBox();
    if (!a || !b) throw new Error('barres absentes');
    expect(Math.abs(a.x + a.width - b.x)).toBeLessThan(5);
    await expect(page.locator('#vue-frise .vue-echeance').first()).toBeVisible();
  });

  test('qui a la main, ce que je débloque, dates intenables', async ({ page }) => {
    await simuler(page);
    await page.goto('/vue-ensemble.html');
    await expect(page.locator('#vue-en-main li')).toContainText(['Méthodes']);
    await expect(page.locator('#vue-en-main li')).toContainText(['21 j']);
    await expect(page.locator('#vue-en-main li')).toContainText(['critique']);
    await expect(page.locator('#vue-debloquent li')).toContainText(['30 min']);
    await expect(page.locator('#vue-debloquent li')).toContainText(['24 tâches derrière']);
    await expect(page.locator('#vue-liste-intenables li')).toContainText(['voulu le 15 janv. 2027']);
    await expect(page.locator('#vue-liste-intenables li')).toContainText(['4 j trop tôt']);
  });

  test('projets choisis en bulles : un paramètre chacun, retenus au rechargement', async ({ page }) => {
    const appels = await simuler(page);
    await page.goto('/vue-ensemble.html');
    await expect.poll(() => appels.length).toBe(1);
    expect(dernier(appels).getAll('projet')).toEqual([]);
    for (const nom of ['NPD.US', 'NPD.MRE']) {
      await page.fill('#vue-projets-saisie', nom);
      await page.locator('.champ-projets-suggestion', { hasText: nom }).first().click();
    }
    await expect.poll(() => dernier(appels).getAll('projet')).toEqual(['NPD.US', 'NPD.MRE']);
    const avant = appels.length;
    await page.reload();
    await expect.poll(() => appels.length).toBe(avant + 1);
    expect(dernier(appels).getAll('projet')).toEqual(['NPD.US', 'NPD.MRE']);
  });

  test('cible choisie envoyée, puis oubliée quand on change de projets', async ({ page }) => {
    const appels = await simuler(page);
    await page.goto('/vue-ensemble.html');
    await expect(page.locator('#vue-cible')).toHaveValue(MONTAGE);
    expect(dernier(appels).get('cible')).toBeNull();
    await page.selectOption('#vue-cible', OUTIL);
    await expect.poll(() => dernier(appels).get('cible')).toBe(OUTIL);
    await page.fill('#vue-projets-saisie', 'NPD.US');
    await page.locator('.champ-projets-suggestion').first().click();
    await expect.poll(() => dernier(appels).getAll('projet')).toEqual(['NPD.US']);
    expect(dernier(appels).get('cible')).toBeNull();
  });

  test('« et si » : le curseur envoie l\'essai, la cible ne bouge pas, on peut l\'annuler', async ({ page }) => {
    const appels = await simuler(page, (route, params) => {
      const essai = params.get('essai');
      return route.fulfill({ json: vue({ jours: essai ? Number(essai.split(':')[1]) : 21 }) });
    });
    await page.goto('/vue-ensemble.html');
    await expect(page.locator('#vue-essai')).toBeHidden();
    await page.locator('#vue-frise .vue-barre').first().click();
    await expect(page.locator('#vue-essai')).toContainText('Concevoir <b>outillage</b>');
    await expect(page.locator('#vue-essai-jours')).toHaveValue('21');
    await page.locator('#vue-essai-jours').fill('10');
    await expect.poll(() => dernier(appels).get('essai')).toBe(`${OUTIL}:10`);
    // Sans quoi la cible par défaut pourrait changer sous le curseur.
    expect(dernier(appels).get('cible')).toBe(MONTAGE);
    await expect(page.locator('#vue-essai-effet')).toContainText('11 j plus tôt');
    await page.click('#vue-essai-annuler');
    await expect.poll(() => dernier(appels).get('essai')).toBeNull();
    await expect(page.locator('#vue-essai')).toBeHidden();
  });

  test('le contexte de la barre est envoyé ; un filtre clientOnly ne recharge rien', async ({ page }) => {
    const appels = await simuler(page, undefined, { contexte: 'pro' });
    await page.goto('/vue-ensemble.html');
    await expect.poll(() => appels.length).toBe(1);
    expect(dernier(appels).get('context')).toBe('pro');
    await page.evaluate(() => document.dispatchEvent(
      new CustomEvent('tw-filter-change', { bubbles: true, detail: { clientOnly: true } })));
    await page.waitForTimeout(300);
    expect(appels.length).toBe(1);
    await page.evaluate(() => /** @type {any} */ (window).twNav.setState({ context: 'perso' }));
    await expect.poll(() => appels.length).toBe(2);
    expect(dernier(appels).get('context')).toBe('perso');
  });

  test('une réponse tardive ne remplace pas la plus récente', async ({ page }) => {
    let liberer = () => {};
    const attente = new Promise((r) => { liberer = () => r(undefined); });
    let rendues = 0;
    const appels = await simuler(page, async (route, params, n) => {
      if (n === 1) await attente;
      await route.fulfill({ json: vue({ plus: { indicateurs: { ...vue().indicateurs, restantes: n === 1 ? 111 : 222 } } }) });
      rendues += 1;
    });
    await page.goto('/vue-ensemble.html');
    await expect.poll(() => appels.length).toBe(1);
    await page.fill('#vue-projets-saisie', 'NPD.US');
    await page.locator('.champ-projets-suggestion').first().click();
    await expect(page.locator('#vue-reste')).toContainText('222');
    liberer();
    await expect.poll(() => rendues).toBe(2);
    await page.waitForTimeout(200);
    await expect(page.locator('#vue-reste')).toContainText('222');
  });

  test('panne : l\'erreur s\'affiche et le contenu périmé disparaît', async ({ page }) => {
    let panne = false;
    await simuler(page, (route) => (panne
      ? route.fulfill({ status: 502, json: { detail: 'Erreur Taskwarrior : panne' } })
      : route.fulfill({ json: vue() })));
    await page.goto('/vue-ensemble.html');
    await expect(page.locator('#vue-contenu')).toBeVisible();
    panne = true;
    await page.selectOption('#vue-cible', OUTIL);
    await expect(page.locator('#vue-erreur')).toContainText('Erreur Taskwarrior : panne');
    await expect(page.locator('#vue-contenu')).toBeHidden();
  });

  test('aucune tâche : un message, pas d\'écran à moitié vide', async ({ page }) => {
    await simuler(page, (route) => route.fulfill({ json: vue({ plus: {
      indicateurs: { restantes: 0, faites: 0, heures: 0, sans_duree: 0, datees: 0, depassees: 0, intenables: 0 },
      projets: [], cible: null, cibles: [], critique: [], branches: [], en_main: [], debloquent: [], intenables: [],
    } }) }));
    await page.goto('/vue-ensemble.html');
    await expect(page.locator('#vue-vide')).toBeVisible();
    await expect(page.locator('#vue-contenu')).toBeHidden();
    await expect(page.locator('#vue-erreur')).toBeHidden();
  });

  test('taches en cycle signalées', async ({ page }) => {
    await simuler(page, (route) => route.fulfill({ json: vue({ plus: { non_ordonnees: 3 } }) }));
    await page.goto('/vue-ensemble.html');
    await expect(page.locator('#vue-limites')).toContainText('3 tâches prises dans une boucle de dépendances');
  });

  test('téléphone : rien ne déborde en largeur', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await simuler(page);
    await page.goto('/vue-ensemble.html');
    await expect(page.locator('#vue-frise .vue-barre').first()).toBeVisible();
    const debord = await page.locator('#vue-page').evaluate((e) => e.scrollWidth - e.clientWidth);
    expect(debord).toBeLessThanOrEqual(0);
  });
});
