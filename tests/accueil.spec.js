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
 *       .objectif-avancement : realise / cible (attendu a date), vide pour un livrable ou statut null
 *       .objectif-prochaine  : description de la prochaine tache, sinon "Aucune tâche"
 *       .objectif-sans-duree : present seulement si statut.sans_duree > 0 :
 *                              "1 tâche sans durée" / "N tâches sans durée"
 *   - prochaine tache, si elle existe :
 *       .objectif-prochaine est un <button> : clic -> GET /api/tasks, la tache de meme uuid
 *       est ouverte dans la popup d'edition (task-editor.js, #task-editor-description...) ;
 *       enregistrer (#task-editor-save) -> PUT /api/task/<uuid>/modify, puis /api/goals relu.
 *       Tache absente de /api/tasks : message d'erreur dans #accueil-message.
 *       button.objectif-terminer (coche) : POST /api/task/<uuid>/done sans confirmation ;
 *       succes ({success: true}) -> /api/goals relu, #accueil-message "Tâche terminée : <desc>" ;
 *       refus (success false ou HTTP d'erreur) -> #accueil-message avec la raison, classe .erreur.
 *       Sans prochaine tache : ni bouton d'edition, ni .objectif-terminer.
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
 *   deliverable, ou statut null : vide.
 *   Statut non_commence, atteint, non_atteint : "realise / cible" sans la parenthese.
 */
const { test, expect } = require('@playwright/test');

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
  prochaine: { uuid: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', id: 3, description: 'Commander les moteurs',
               project: 'SRMix.US.achats', scheduled: null, due: null, urgency: 9 },
};

async function simuler(page, { goals = [ORIENTATION, GREC, SRMIX], illisibles = [], echec = false } = {}) {
  const etat = { lectures: 0 };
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
    await expect(l.locator('.objectif-prochaine')).toHaveText('Course au parc de Sceaux');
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

  test('livrable : non calcule, sans avancement', async ({ page }) => {
    await simuler(page);
    await ouvrir(page);
    const l = ligne(page, G3);
    await expect(l.locator('.objectif-statut')).toHaveAttribute('data-statut', 'non_calcule');
    await expect(l.locator('.objectif-statut')).toHaveText('Non calculé');
    await expect(l.locator('.objectif-avancement')).toHaveText('');
    await expect(l.locator('.objectif-prochaine')).toHaveText('Commander les moteurs');
  });

  test('statut null : fiche invalide, la ligne reste affichee', async ({ page }) => {
    await simuler(page, { goals: [{ ...ORIENTATION, debut: null, statut: null }] });
    await ouvrir(page);
    const l = ligne(page, G1);
    await expect(l.locator('.objectif-statut')).toHaveAttribute('data-statut', 'aucun');
    await expect(l.locator('.objectif-statut')).toHaveText('Fiche invalide');
    await expect(l.locator('.objectif-avancement')).toHaveText('');
    await expect(l.locator('.objectif-prochaine')).toHaveText('Course au parc de Sceaux');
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

const TACHE_COMPLETE = {
  uuid: ORIENTATION.prochaine.uuid, id: 12, status: 'pending',
  description: 'Course au parc de Sceaux (depuis /api/tasks)', project: 'Perso.Orientation',
  tags: [], urgency: 4.2, entry: '20261201T100000Z',
};

/** /api/goals renvoie successivement les jeux donnes (le dernier se repete). */
async function simulerSuite(page, suites) {
  const etat = { lectures: 0, dones: [], modifs: [], taches: 0 };
  await page.route('**/api/goals', (route) => {
    const goals = suites[Math.min(etat.lectures, suites.length - 1)];
    etat.lectures++;
    return route.fulfill({ json: { goals, illisibles: [] } });
  });
  await page.route('**/api/tasks*', (route) => {
    etat.taches++;
    return route.fulfill({ json: { success: true, tasks: [TACHE_COMPLETE] } });
  });
  await page.route('**/api/projects', (route) => route.fulfill({ json: { success: true, projects: [] } }));
  await page.route('**/api/contexts', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/tags', (route) => route.fulfill({ json: { success: true, tags: [] } }));
  return etat;
}

test.describe('Accueil : agir sur la prochaine tache', () => {
  test("clic sur la prochaine tache : popup d'edition remplie depuis /api/tasks", async ({ page }) => {
    const erreurs = [];
    page.on('pageerror', (e) => erreurs.push(e));
    const etat = await simulerSuite(page, [[ORIENTATION]]);
    await ouvrir(page);
    await ligne(page, G1).locator('button.objectif-prochaine').click();
    await expect(page.locator('#task-editor-description')).toBeVisible();
    await expect(page.locator('#task-editor-description')).toHaveValue(TACHE_COMPLETE.description);
    expect(etat.taches).toBeGreaterThan(0);
    expect(erreurs).toEqual([]);
  });

  test('enregistrer dans la popup modifie la tache puis relit les objectifs', async ({ page }) => {
    const etat = await simulerSuite(page, [[ORIENTATION]]);
    await page.route('**/api/task/*/modify', (route) => {
      etat.modifs.push(route.request().url().split('/').slice(-2)[0]);
      return route.fulfill({ json: { success: true, task: TACHE_COMPLETE } });
    });
    await ouvrir(page);
    await expect(ligne(page, G1)).toBeVisible();
    const avant = etat.lectures;
    await ligne(page, G1).locator('button.objectif-prochaine').click();
    await page.fill('#task-editor-description', 'Course au parc de Sceaux, 5 km');
    await page.click('#task-editor-save');
    await expect.poll(() => etat.modifs).toEqual([TACHE_COMPLETE.uuid]);
    await expect.poll(() => etat.lectures).toBeGreaterThan(avant);
  });

  test('tache absente de /api/tasks : erreur visible, pas de popup', async ({ page }) => {
    await simulerSuite(page, [[{ ...ORIENTATION, prochaine: { ...ORIENTATION.prochaine,
      uuid: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' } }]]);
    await ouvrir(page);
    await ligne(page, G1).locator('button.objectif-prochaine').click();
    await expect(page.locator('#accueil-message')).toBeVisible();
    await expect(page.locator('#accueil-message')).toHaveClass(/erreur/);
    await expect(page.locator('#task-editor-description')).toBeHidden();
  });

  test('coche : termine la tache, relit les objectifs, affiche la suivante', async ({ page }) => {
    const suivante = { ...ORIENTATION, prochaine: { ...ORIENTATION.prochaine,
      uuid: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', description: 'Acheter une boussole' } };
    const etat = await simulerSuite(page, [[ORIENTATION], [suivante]]);
    await page.route('**/api/task/*/done', (route) => {
      etat.dones.push({ methode: route.request().method(), uuid: route.request().url().split('/').slice(-2)[0] });
      return route.fulfill({ json: { success: true } });
    });
    await ouvrir(page);
    await ligne(page, G1).locator('button.objectif-terminer').click();
    await expect(ligne(page, G1).locator('.objectif-prochaine')).toHaveText('Acheter une boussole');
    expect(etat.dones).toEqual([{ methode: 'POST', uuid: ORIENTATION.prochaine.uuid }]);
    await expect(page.locator('#accueil-message')).toHaveText('Tâche terminée : Course au parc de Sceaux');
    await expect(page.locator('#accueil-message')).not.toHaveClass(/erreur/);
  });

  test('coche refusee : raison affichee en erreur', async ({ page }) => {
    await simulerSuite(page, [[ORIENTATION]]);
    await page.route('**/api/task/*/done', (route) =>
      route.fulfill({ json: { success: false, message: 'Taskwarrior a refusé' } }));
    await ouvrir(page);
    await ligne(page, G1).locator('button.objectif-terminer').click();
    await expect(page.locator('#accueil-message')).toContainText('Taskwarrior a refusé');
    await expect(page.locator('#accueil-message')).toHaveClass(/erreur/);
    await expect(ligne(page, G1).locator('.objectif-prochaine')).toHaveText('Course au parc de Sceaux');
  });

  test('sans prochaine tache : ni edition ni coche', async ({ page }) => {
    await simulerSuite(page, [[GREC]]);
    await ouvrir(page);
    await expect(ligne(page, G2).locator('.objectif-prochaine')).toHaveText('Aucune tâche');
    await expect(ligne(page, G2).locator('button.objectif-prochaine')).toHaveCount(0);
    await expect(ligne(page, G2).locator('.objectif-terminer')).toHaveCount(0);
  });
});
