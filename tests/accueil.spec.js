// @ts-check
/**
 * Contrat de la page d'accueil (accueil.html / accueil.js / accueil.css), premier morceau :
 * une ligne par objectif. Conception : docs/objectifs.md (« Accueil »).
 * API : GET /api/goals (test_goals_api.py) -> { goals: [...], illisibles: [...] }, chaque
 * objectif portant `statut` (objectifs.statut_objectif, ou null si fiche invalide) et
 * `prochaine` (objectifs.prochaine_tache, ou null). Toute l'API est simulee : aucune base touchee.
 *
 * ## Selecteurs
 *   - lien nav.js       : a.tw-nav-link, texte "Accueil", href finissant par accueil.html,
 *                         PREMIER lien de la barre
 *   - page racine       : `/` sert l'accueil (lien Accueil actif) ; la liste des taches est a
 *                         /index.html, lien "List" de la barre
 *   - liste             : #accueil-objectifs, un <li data-uuid="..."> par objectif, dans l'ordre de l'API
 *       .objectif-phrase     : la phrase
 *       .objectif-projet     : le projet racine (celui ou ajouter les taches de l'objectif)
 *       .objectif-statut     : attribut data-statut = code du statut ("aucun" si statut null),
 *                              texte = libelle ci-dessous
 *       .objectif-avancement : realise / cible (attendu a date), voir plus bas
 *       .objectif-prochaine  : la prochaine tache, en TaskCard (.task-card, task-card.js) construite
 *                              depuis `prochaine` (tache complete) ; sinon le texte "Aucune tâche"
 *       .objectif-sans-duree : present seulement si statut.sans_duree > 0 :
 *                              "1 tâche sans durée" / "N tâches sans durée"
 *   - etat visuel (refonte du 2026-12-22) :
 *       .objectif-barre      : role=progressbar, aria-valuenow = part faite en % (entier, borne a 100) ;
 *                              absente si statut null, ou livrable sans aucune tache
 *       .objectif-barre-fait : style width = cette part
 *       .objectif-barre-attendu : repere de l'attendu a date, style left = attendu / cible en % ;
 *                              present seulement quand l'avancement montre "(attendu ...)"
 *       .objectif-delai      : "commence dans N jours", "reste N jours", "dernier jour" ou "terminé",
 *                              en jours calendaires locaux ("1 jour" au singulier) ; vide sans dates
 *       Livrable : `taches` = {terminees, restantes} (GET /api/goals) remplit barre et avancement,
 *       un constat, pas un statut (qui reste "Non calculé").
 *   - #accueil-objectifs est AVANT #accueil-aujourdhui dans la page
 *   - actions des cartes (Edit, Done...) : relisent /api/goals ; refus -> #accueil-message, classe .erreur
 *   - vide              : #accueil-vide visible si aucun objectif, contient un lien vers goals.html
 *   - illisibles        : #accueil-illisibles, un <li> par fiche (phrase + erreur) ; masque si aucune
 *   - erreur            : #accueil-erreur visible avec le message si /api/goals echoue
 *
 * ## Libelles des statuts
 *   a_l_heure "À l'heure", a_risque "À risque", en_retard "En retard",
 *   non_commence "Pas commencé", atteint "Atteint", non_atteint "Non atteint",
 *   non_calcule "Non calculé", null -> "Fiche invalide".
 *
 * ## Avancement (nombres a la francaise, au plus une decimale, zeros inutiles retires)
 *   frequency : "3 / 8 (attendu 3,5)"
 *   time      : minutes en heures : "4,5 h / 22,5 h (attendu 6 h)"
 *   deliverable : "5 / 12 tâches terminées" (terminees / total), vide si aucune tache.
 *   statut null : vide.
 *   Statut non_commence, atteint, non_atteint : "realise / cible" sans la parenthese.
 */
const { test, expect } = require('@playwright/test');

const MAINTENANT = new Date('2027-01-31T09:00:00Z'); // 31/01, fin le 31/03 : 59 jours

test.use({ timezoneId: 'Europe/Paris', locale: 'en-US' });
test.describe.configure({ mode: 'parallel' });

const G1 = '11111111-1111-4111-8111-111111111111';
const G2 = '22222222-2222-4222-8222-222222222222';
const G3 = '33333333-3333-4333-8333-333333333333';

const base = { debut: '20261231T230000Z', fin: '20270331T215959Z', creneaux: [] };

const ORIENTATION = {
  ...base, uuid: G1, phrase: "Séances d'orientation", projet: 'Perso.Orientation',
  nature: 'frequency', cible: 8, tolerance: 20,
  statut: { statut: 'a_risque', realise: 3, attendu: 3.47, cible: 8, sans_duree: 0 },
  prochaine: { uuid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', id: 12, description: 'Course au parc de Sceaux',
               project: 'Perso.Orientation', scheduled: null, due: null, urgency: 4.2 },
};
const GREC = {
  ...base, uuid: G2, phrase: 'Grec : 15 min par jour', projet: 'Perso.Grec',
  nature: 'time', cible: 1350, tolerance: 25,
  statut: { statut: 'en_retard', realise: 270, attendu: 360, cible: 1350, sans_duree: 2 },
  prochaine: null,
};
const SRMIX = {
  ...base, uuid: G3, phrase: 'Livrer SRMix US', projet: 'SRMix.US',
  nature: 'deliverable', cible: null, tolerance: null,
  statut: { statut: 'non_calcule', realise: null, attendu: null, cible: null, sans_duree: 0 },
  taches: { terminees: 5, restantes: 7 },
  prochaine: { uuid: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', id: 3, description: 'Commander les moteurs',
               project: 'SRMix.US.achats', scheduled: null, due: null, urgency: 9 },
};

async function simuler(page, { goals = [ORIENTATION, GREC, SRMIX], illisibles = [], echec = false } = {}) {
  const etat = { lectures: 0 };
  await page.clock.setFixedTime(MAINTENANT);
  await page.route('**/api/goals', async (route) => {
    etat.lectures++;
    if (echec) return route.fulfill({ status: 502, json: { detail: 'Erreur Taskwarrior : boum' } });
    return route.fulfill({ json: { goals, illisibles } });
  });
  await page.route('**/api/tasks*', (route) => route.fulfill({ json: { success: true, tasks: [] } }));
  await page.route('**/api/projects', (route) => route.fulfill({ json: { success: true, projects: [] } }));
  await page.route('**/api/contexts', (route) => route.fulfill({ json: [] }));
  return etat;
}

async function ouvrir(page) {
  await page.goto('/accueil.html');
  await expect(page.locator('#accueil-objectifs')).toBeAttached();
}

const ligne = (page, uuid) => page.locator(`#accueil-objectifs li[data-uuid="${uuid}"]`);

test.describe('Accueil : une ligne par objectif', () => {
  test('lien Accueil en tete de la barre de navigation', async ({ page }) => {
    await simuler(page);
    await ouvrir(page);
    const premier = page.locator('a.tw-nav-link').first();
    await expect(premier).toHaveText('Accueil');
    await expect(premier).toHaveAttribute('href', /accueil\.html$/);
  });

  test("la page racine est l'accueil", async ({ page }) => {
    const etat = await simuler(page);
    await page.goto('/');
    await expect(page.locator('#accueil-objectifs li')).toHaveCount(3);
    expect(etat.lectures).toBeGreaterThan(0);
    await expect(page.locator('#accueil-erreur')).toBeHidden();
    await expect(page.locator('a.tw-nav-link.active')).toHaveText('Accueil');
  });

  test('le lien List mene a la liste des taches', async ({ page }) => {
    await simuler(page);
    await page.goto('/');
    await page.locator('a.tw-nav-link', { hasText: 'List' }).click();
    await expect(page).toHaveURL(/\/index\.html$/);
    await expect(page.locator('#accueil-objectifs')).toHaveCount(0);
    await expect(page.locator('a.tw-nav-link.active')).toHaveText('List');
  });

  test("une ligne par objectif, dans l'ordre de l'API", async ({ page }) => {
    const etat = await simuler(page);
    await ouvrir(page);
    const lignes = page.locator('#accueil-objectifs li');
    await expect(lignes).toHaveCount(3);
    expect(etat.lectures).toBeGreaterThan(0);
    await expect(lignes.nth(0)).toHaveAttribute('data-uuid', G1);
    await expect(lignes.nth(1)).toHaveAttribute('data-uuid', G2);
    await expect(lignes.nth(2)).toHaveAttribute('data-uuid', G3);
    await expect(ligne(page, G1).locator('.objectif-phrase')).toHaveText("Séances d'orientation");
    await expect(page.locator('#accueil-erreur')).toBeHidden();
    await expect(page.locator('#accueil-vide')).toBeHidden();
  });

  test('chaque ligne affiche le projet racine', async ({ page }) => {
    await simuler(page);
    await ouvrir(page);
    await expect(ligne(page, G1).locator('.objectif-projet')).toHaveText('Perso.Orientation');
    await expect(ligne(page, G2).locator('.objectif-projet')).toHaveText('Perso.Grec');
    await expect(ligne(page, G3).locator('.objectif-projet')).toHaveText('SRMix.US');
  });

  test('frequence : statut, avancement contre attendu, prochaine tache', async ({ page }) => {
    await simuler(page);
    await ouvrir(page);
    const l = ligne(page, G1);
    await expect(l.locator('.objectif-statut')).toHaveAttribute('data-statut', 'a_risque');
    await expect(l.locator('.objectif-statut')).toHaveText('À risque');
    await expect(l.locator('.objectif-avancement')).toHaveText('3 / 8 (attendu 3,5)');
    await expect(l.locator('.objectif-prochaine .task-description')).toHaveText('Course au parc de Sceaux');
    await expect(l.locator('.objectif-sans-duree')).toHaveCount(0);
  });

  test('temps : heures, taches sans duree signalees, aucune prochaine tache', async ({ page }) => {
    await simuler(page);
    await ouvrir(page);
    const l = ligne(page, G2);
    await expect(l.locator('.objectif-statut')).toHaveAttribute('data-statut', 'en_retard');
    await expect(l.locator('.objectif-statut')).toHaveText('En retard');
    await expect(l.locator('.objectif-avancement')).toHaveText('4,5 h / 22,5 h (attendu 6 h)');
    await expect(l.locator('.objectif-prochaine')).toHaveText('Aucune tâche');
    await expect(l.locator('.objectif-sans-duree')).toHaveText('2 tâches sans durée');
  });

  test('livrable : statut non calcule, mais taches terminees sur le total', async ({ page }) => {
    await simuler(page);
    await ouvrir(page);
    const l = ligne(page, G3);
    await expect(l.locator('.objectif-statut')).toHaveAttribute('data-statut', 'non_calcule');
    await expect(l.locator('.objectif-statut')).toHaveText('Non calculé');
    await expect(l.locator('.objectif-avancement')).toHaveText('5 / 12 tâches terminées');
    await expect(l.locator('.objectif-barre')).toHaveAttribute('aria-valuenow', '42');
    await expect(l.locator('.objectif-barre-attendu')).toHaveCount(0);
    await expect(l.locator('.objectif-prochaine')).toContainText('Commander les moteurs');
  });

  test('livrable sans aucune tache : ni barre ni avancement', async ({ page }) => {
    await simuler(page, { goals: [{ ...SRMIX, taches: { terminees: 0, restantes: 0 }, prochaine: null }] });
    await ouvrir(page);
    await expect(ligne(page, G3).locator('.objectif-avancement')).toHaveText('');
    await expect(ligne(page, G3).locator('.objectif-barre')).toHaveCount(0);
  });

  test('barre : part faite, repere de l’attendu, delai restant', async ({ page }) => {
    await simuler(page);
    await ouvrir(page);
    const l = ligne(page, G1);
    const barre = l.locator('.objectif-barre');
    await expect(barre).toBeVisible();
    await expect(barre).toHaveAttribute('role', 'progressbar');
    await expect(barre).toHaveAttribute('aria-valuenow', '38');
    // Ce que voit l'utilisateur : 3/8 rempli, le repere un peu plus loin (3,47/8).
    const larg = (await barre.boundingBox()).width;
    const fait = await l.locator('.objectif-barre-fait').boundingBox();
    const attendu = await l.locator('.objectif-barre-attendu').boundingBox();
    expect(Math.abs(fait.width / larg - 0.375)).toBeLessThan(0.02);
    expect(attendu.x).toBeGreaterThan(fait.x + fait.width);
    await expect(l.locator('.objectif-delai')).toHaveText('reste 59 jours');
  });

  test('barre bornee a 100, delai avant le debut et apres la fin', async ({ page }) => {
    await simuler(page, { goals: [
      { ...ORIENTATION, debut: '20261231T230000Z', fin: '20270129T225959Z',
        statut: { statut: 'atteint', realise: 9, attendu: 8, cible: 8, sans_duree: 0 } },
      { ...GREC, debut: '20270131T230000Z',
        statut: { statut: 'non_commence', realise: 0, attendu: 0, cible: 1350, sans_duree: 0 } },
    ] });
    await ouvrir(page);
    await expect(ligne(page, G1).locator('.objectif-barre')).toHaveAttribute('aria-valuenow', '100');
    await expect(ligne(page, G1).locator('.objectif-barre-attendu')).toHaveCount(0);
    await expect(ligne(page, G1).locator('.objectif-delai')).toHaveText('terminé');
    await expect(ligne(page, G2).locator('.objectif-barre')).toHaveAttribute('aria-valuenow', '0');
    await expect(ligne(page, G2).locator('.objectif-delai')).toHaveText('commence dans 1 jour');
  });

  test('les objectifs passent avant les taches du jour', async ({ page }) => {
    await simuler(page);
    await ouvrir(page);
    await expect(page.locator('#accueil-objectifs li')).toHaveCount(3);
    const avant = await page.evaluate(() => !!(document.getElementById('accueil-objectifs')
      .compareDocumentPosition(document.getElementById('accueil-aujourdhui')) & 4));
    expect(avant).toBe(true);
  });

  test('statut null : fiche invalide, la ligne reste affichee', async ({ page }) => {
    await simuler(page, { goals: [{ ...ORIENTATION, debut: null, statut: null }] });
    await ouvrir(page);
    const l = ligne(page, G1);
    await expect(l.locator('.objectif-statut')).toHaveAttribute('data-statut', 'aucun');
    await expect(l.locator('.objectif-statut')).toHaveText('Fiche invalide');
    await expect(l.locator('.objectif-avancement')).toHaveText('');
    await expect(l.locator('.objectif-prochaine .task-description')).toHaveText('Course au parc de Sceaux');
  });

  test('periode terminee ou pas commencee : avancement sans attendu', async ({ page }) => {
    await simuler(page, { goals: [
      { ...ORIENTATION, statut: { statut: 'atteint', realise: 9, attendu: 8, cible: 8, sans_duree: 1 } },
      { ...GREC, statut: { statut: 'non_commence', realise: 0, attendu: 0, cible: 1350, sans_duree: 0 } },
    ] });
    await ouvrir(page);
    await expect(ligne(page, G1).locator('.objectif-statut')).toHaveText('Atteint');
    await expect(ligne(page, G1).locator('.objectif-avancement')).toHaveText('9 / 8');
    await expect(ligne(page, G1).locator('.objectif-sans-duree')).toHaveText('1 tâche sans durée');
    await expect(ligne(page, G2).locator('.objectif-statut')).toHaveText('Pas commencé');
    await expect(ligne(page, G2).locator('.objectif-avancement')).toHaveText('0 h / 22,5 h');
  });

  test('chaque statut a son libelle', async ({ page }) => {
    const libelles = {
      a_l_heure: "À l'heure", a_risque: 'À risque', en_retard: 'En retard',
      non_commence: 'Pas commencé', atteint: 'Atteint', non_atteint: 'Non atteint',
    };
    const goals = Object.keys(libelles).map((code, i) => ({
      ...ORIENTATION, uuid: `${i}0000000-0000-4000-8000-000000000000`,
      statut: { statut: code, realise: 1, attendu: 1, cible: 8, sans_duree: 0 },
    }));
    await simuler(page, { goals });
    await ouvrir(page);
    for (const [i, code] of Object.keys(libelles).entries()) {
      const s = page.locator('#accueil-objectifs li').nth(i).locator('.objectif-statut');
      await expect(s).toHaveAttribute('data-statut', code);
      await expect(s).toHaveText(libelles[code]);
    }
  });

  test('aucun objectif : message et lien vers la revue trimestrielle', async ({ page }) => {
    await simuler(page, { goals: [] });
    await ouvrir(page);
    await expect(page.locator('#accueil-objectifs li')).toHaveCount(0);
    await expect(page.locator('#accueil-vide')).toBeVisible();
    await expect(page.locator('#accueil-vide a')).toHaveAttribute('href', /goals\.html$/);
  });

  test('fiches illisibles listees a part', async ({ page }) => {
    await simuler(page, { illisibles: [{ uuid: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      phrase: 'Fiche cassée', erreur: "nature absente ou inconnue : 'bidon'" }] });
    await ouvrir(page);
    const ill = page.locator('#accueil-illisibles li');
    await expect(ill).toHaveCount(1);
    await expect(ill).toContainText('Fiche cassée');
    await expect(ill).toContainText('bidon');
    await expect(page.locator('#accueil-objectifs li')).toHaveCount(3);
  });

  test('sans fiche illisible, le bloc est masque', async ({ page }) => {
    await simuler(page);
    await ouvrir(page);
    await expect(page.locator('#accueil-objectifs li')).toHaveCount(3);
    await expect(page.locator('#accueil-illisibles')).toBeHidden();
  });

  test("echec de l'API : erreur visible", async ({ page }) => {
    await simuler(page, { echec: true });
    await ouvrir(page);
    await expect(page.locator('#accueil-erreur')).toBeVisible();
    await expect(page.locator('#accueil-erreur')).toContainText('502');
    await expect(page.locator('#accueil-objectifs li')).toHaveCount(0);
  });
});

const COMPLETE = { ...ORIENTATION, prochaine: { ...ORIENTATION.prochaine, status: 'pending',
  tags: ['perso', 'sport'], estTime: 'PT1H', entry: '20261201T100000Z' } };

/** /api/goals renvoie successivement les jeux donnes (le dernier se repete). */
async function simulerSuite(page, suites) {
  const etat = { lectures: 0, dones: [], modifs: [] };
  await page.route('**/api/goals', (route) => {
    const goals = suites[Math.min(etat.lectures, suites.length - 1)];
    etat.lectures++;
    return route.fulfill({ json: { goals, illisibles: [] } });
  });
  await page.route('**/api/tasks*', (route) => route.fulfill({ json: { success: true, tasks: [] } }));
  await page.route('**/api/projects', (route) => route.fulfill({ json: { success: true, projects: [] } }));
  await page.route('**/api/contexts', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/tags', (route) => route.fulfill({ json: { success: true, tags: [] } }));
  return etat;
}

async function agir(l, action) {
  await l.locator('.dropdown-expand').click();
  await l.locator('.task-' + action).click();
}

test.describe('Accueil : agir sur la prochaine tache (TaskCard)', () => {
  test('Edit puis enregistrer : tags conserves, objectifs relus', async ({ page }) => {
    const erreurs = [];
    page.on('pageerror', (e) => erreurs.push(e));
    const etat = await simulerSuite(page, [[COMPLETE]]);
    await page.route('**/api/task/*/modify', (route) => {
      etat.modifs.push({ uuid: route.request().url().split('/').slice(-2)[0], corps: route.request().postDataJSON() });
      return route.fulfill({ json: { success: true, task: COMPLETE.prochaine } });
    });
    await ouvrir(page);
    await expect(ligne(page, G1)).toBeVisible();
    const avant = etat.lectures;
    await agir(ligne(page, G1), 'edit');
    await expect(page.locator('#task-editor-description')).toHaveValue('Course au parc de Sceaux');
    await page.fill('#task-editor-description', 'Course au parc de Sceaux, 5 km');
    await page.click('#task-editor-save');
    await expect.poll(() => etat.modifs.length).toBe(1);
    expect(etat.modifs[0].uuid).toBe(COMPLETE.prochaine.uuid);
    // La carte recoit la tache entiere : une carte partielle effacerait les tags.
    expect(etat.modifs[0].corps.tags).toEqual(['perso', 'sport']);
    await expect.poll(() => etat.lectures).toBeGreaterThan(avant);
    expect(erreurs).toEqual([]);
  });

  test('Done : termine la tache, relit les objectifs, affiche la suivante', async ({ page }) => {
    const suivante = { ...COMPLETE, prochaine: { ...COMPLETE.prochaine,
      uuid: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', description: 'Acheter une boussole' } };
    const etat = await simulerSuite(page, [[COMPLETE], [suivante]]);
    await page.route('**/api/task/*/done', (route) => {
      etat.dones.push({ methode: route.request().method(), uuid: route.request().url().split('/').slice(-2)[0] });
      return route.fulfill({ json: { success: true } });
    });
    await ouvrir(page);
    await agir(ligne(page, G1), 'done');
    await expect(ligne(page, G1).locator('.task-description')).toHaveText('Acheter une boussole');
    expect(etat.dones).toEqual([{ methode: 'POST', uuid: COMPLETE.prochaine.uuid }]);
    await expect(page.locator('#accueil-message')).not.toHaveClass(/erreur/);
  });

  test('Done refuse : raison affichee en erreur', async ({ page }) => {
    await simulerSuite(page, [[COMPLETE]]);
    await page.route('**/api/task/*/done', (route) =>
      route.fulfill({ json: { success: false, message: 'Taskwarrior a refusé' } }));
    await ouvrir(page);
    await agir(ligne(page, G1), 'done');
    await expect(page.locator('#accueil-message')).toContainText('Taskwarrior a refusé');
    await expect(page.locator('#accueil-message')).toHaveClass(/erreur/);
    await expect(ligne(page, G1).locator('.task-description')).toHaveText('Course au parc de Sceaux');
  });

  test('sans prochaine tache : aucune carte', async ({ page }) => {
    await simulerSuite(page, [[GREC]]);
    await ouvrir(page);
    await expect(ligne(page, G2).locator('.objectif-prochaine')).toHaveText('Aucune tâche');
    await expect(ligne(page, G2).locator('.task-card')).toHaveCount(0);
  });
});
