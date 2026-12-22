// @ts-check
/**
 * Contrat de la page Objectifs (goals.html / goals.js), lot 1 : revue trimestrielle.
 * Conception : docs/objectifs.md. API : test_goals_api.py (GET/POST /api/goals,
 * PUT /api/goals/{uuid}). Toute l'API est simulee (page.route) : aucune base touchee.
 *
 * ## Selecteurs
 *   - lien nav.js          : a.tw-nav-link, texte "Objectifs", href finissant par goals.html
 *   - liste                : #objectifs-liste, un <li data-uuid="..."> par objectif,
 *                            texte contenant la phrase ; bouton .objectif-modifier dedans
 *   - fiches illisibles    : #objectifs-illisibles, un <li> par fiche (phrase + erreur)
 *   - nouvel objectif      : #objectif-nouveau (ouvre #objectif-form, vide)
 *   - formulaire           : #objectif-form
 *       #objectif-phrase (texte), #objectif-nature (select : deliverable/frequency/time),
 *       #objectif-cible (nombre ; en HEURES pour la nature time, decimales permises),
 *       #objectif-tolerance (nombre, %),
 *       #objectif-debut / #objectif-fin : champs TEXTE jj/mm/aaaa (un input type=date suit la
 *       langue du navigateur : 02/04/2027 tape dans un Chrome anglais donnait le 4 fevrier) ;
 *       a cote, bouton .objectif-calendrier qui ouvre #objectif-debut-calendrier /
 *       #objectif-fin-calendrier (input type=date) ; choisir une date remplit le champ texte.
 *       Date illisible ou impossible (31/02) : erreur dans #objectif-erreurs, rien envoye.
 *       #objectif-projet (texte, datalist depuis /api/projects)
 *       creneaux : #objectif-creneau-ajouter ajoute une ligne .objectif-creneau dans
 *       #objectif-creneaux ; chaque ligne : select.creneau-jour (mon..sun),
 *       input.creneau-debut / input.creneau-fin (type=time), bouton .creneau-retirer
 *       #objectif-enregistrer, #objectif-annuler
 *       #objectif-erreurs : un <li> par erreur (400 -> detail.erreurs ; 502 -> detail)
 *   - nature deliverable : #objectif-cible et #objectif-tolerance masques, envoyes a null.
 *
 * ## Corps envoye
 *   { phrase, nature, cible, tolerance, debut, fin, projet, creneaux: [{jour, debut, fin}] }
 *   debut : minuit LOCAL de la date saisie ; fin : 23:59:59 LOCAL (la journee de fin compte,
 *   comme `eod` dans Taskwarrior). En UTC au format Taskwarrior
 *   (YYYYMMDDTHHMMSSZ). Cible d'un objectif de temps : minutes entieres (22,5 h -> 1350).
 */
const { test, expect } = require('@playwright/test');

// Locale anglaise volontaire : c'est la configuration qui inversait jour et mois.
test.use({ timezoneId: 'Europe/Paris', locale: 'en-US' });
test.describe.configure({ mode: 'parallel' });

const G1 = '11111111-1111-4111-8111-111111111111';
const G2 = '22222222-2222-4222-8222-222222222222';

const GREC = {
  uuid: G1, phrase: 'Grec : 15 min par jour', projet: 'Perso.Grec',
  debut: '20261231T230000Z', fin: '20270331T215959Z',
  nature: 'time', cible: 1350, tolerance: 25, creneaux: [],
};
const ORIENTATION = {
  uuid: G2, phrase: "Séances d'orientation", projet: 'Perso.Orientation',
  debut: '20261231T230000Z', fin: '20270331T215959Z',
  nature: 'frequency', cible: 8, tolerance: 20,
  creneaux: [{ jour: 'sat', debut: '13:00', fin: '17:00' }], tags: ['perso'],
};

/** Simule l'API ; rend les compteurs et les corps recus. */
async function simuler(page, { goals = [GREC], illisibles = [], reponseEcriture } = {}) {
  const etat = { lectures: 0, posts: [], puts: [], goals: [...goals] };
  await page.route('**/api/goals', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      etat.lectures++;
      return route.fulfill({ json: { goals: etat.goals, illisibles } });
    }
    if (req.method() === 'POST') {
      const corps = req.postDataJSON();
      etat.posts.push(corps);
      if (reponseEcriture) return route.fulfill(reponseEcriture);
      const cree = { ...corps, uuid: G2 };
      etat.goals.push(cree);
      return route.fulfill({ json: { success: true, goal: cree } });
    }
    return route.fallback();
  });
  await page.route('**/api/goals/*', async (route) => {
    const req = route.request();
    if (req.method() !== 'PUT') return route.fallback();
    const corps = req.postDataJSON();
    const uuid = req.url().split('/').pop();
    etat.puts.push({ uuid, corps });
    if (reponseEcriture) return route.fulfill(reponseEcriture);
    etat.goals = etat.goals.map((g) => (g.uuid === uuid ? { ...corps, uuid } : g));
    return route.fulfill({ json: { success: true, goal: { ...corps, uuid } } });
  });
  await page.route('**/api/projects', (route) =>
    route.fulfill({ json: { success: true, projects: ['Perso.Grec', 'Perso.Orientation', 'SRMix.US'] } }));
  await page.route('**/api/contexts', (route) => route.fulfill({ json: [] }));
  return etat;
}

async function ouvrir(page) {
  await page.goto('/goals.html');
  await expect(page.locator('#objectifs-liste')).toBeVisible();
}

async function remplir(page, champs) {
  if (champs.phrase !== undefined) await page.fill('#objectif-phrase', champs.phrase);
  if (champs.nature !== undefined) await page.selectOption('#objectif-nature', champs.nature);
  if (champs.cible !== undefined) await page.fill('#objectif-cible', champs.cible);
  if (champs.tolerance !== undefined) await page.fill('#objectif-tolerance', champs.tolerance);
  if (champs.debut !== undefined) await page.fill('#objectif-debut', champs.debut);
  if (champs.fin !== undefined) await page.fill('#objectif-fin', champs.fin);
  if (champs.projet !== undefined) await page.fill('#objectif-projet', champs.projet);
}

test.describe('Page Objectifs', () => {
  test('lien Objectifs dans la barre de navigation', async ({ page }) => {
    await simuler(page);
    await ouvrir(page);
    const lien = page.locator('a.tw-nav-link', { hasText: 'Objectifs' });
    await expect(lien).toHaveAttribute('href', /goals\.html$/);
  });

  test('liste les objectifs et isole les fiches illisibles', async ({ page }) => {
    await simuler(page, {
      goals: [GREC, ORIENTATION],
      illisibles: [{ uuid: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', phrase: 'Fiche cassée',
                     erreur: "nature absente ou inconnue : 'bidon'" }],
    });
    await ouvrir(page);
    await expect(page.locator(`#objectifs-liste li[data-uuid="${G1}"]`)).toContainText('Grec : 15 min par jour');
    await expect(page.locator(`#objectifs-liste li[data-uuid="${G2}"]`)).toContainText("Séances d'orientation");
    const illisible = page.locator('#objectifs-illisibles li');
    await expect(illisible).toHaveCount(1);
    await expect(illisible).toContainText('Fiche cassée');
    await expect(illisible).toContainText('bidon');
  });

  test('cree un objectif de frequence : corps exact, dates en UTC, liste rechargee', async ({ page }) => {
    const etat = await simuler(page);
    await ouvrir(page);
    await page.click('#objectif-nouveau');
    await expect(page.locator('#objectif-form')).toBeVisible();
    await expect(page.locator('#objectif-phrase')).toHaveValue('');
    await remplir(page, {
      phrase: "Séances d'orientation", nature: 'frequency', cible: '8', tolerance: '20',
      debut: '01/01/2027', fin: '31/03/2027', projet: 'Perso.Orientation',
    });
    await page.click('#objectif-creneau-ajouter');
    const ligne = page.locator('#objectif-creneaux .objectif-creneau').last();
    await ligne.locator('select.creneau-jour').selectOption('sat');
    await ligne.locator('input.creneau-debut').fill('13:00');
    await ligne.locator('input.creneau-fin').fill('17:00');
    const lecturesAvant = etat.lectures;
    await page.click('#objectif-enregistrer');

    await expect.poll(() => etat.posts.length).toBe(1);
    expect(etat.posts[0]).toEqual({
      phrase: "Séances d'orientation", nature: 'frequency', cible: 8, tolerance: 20,
      // debut minuit, fin 23:59:59 a Paris : UTC+1 en hiver, UTC+2 apres le 28/03/2027
      debut: '20261231T230000Z', fin: '20270331T215959Z',
      projet: 'Perso.Orientation',
      creneaux: [{ jour: 'sat', debut: '13:00', fin: '17:00' }],
      tags: [],
    });
    await expect.poll(() => etat.lectures).toBeGreaterThan(lecturesAvant);
    await expect(page.locator(`#objectifs-liste li[data-uuid="${G2}"]`)).toContainText("Séances d'orientation");
    await expect(page.locator('#objectif-form')).toBeHidden();
    await expect(page.locator('#objectif-erreurs li')).toHaveCount(0);
  });

  test('objectif de temps : cible saisie en heures, envoyee en minutes', async ({ page }) => {
    const etat = await simuler(page);
    await ouvrir(page);
    await page.click('#objectif-nouveau');
    await remplir(page, {
      phrase: 'Grec', nature: 'time', cible: '22.5', tolerance: '25',
      debut: '01/01/2027', fin: '31/03/2027', projet: 'Perso.Grec',
    });
    await page.click('#objectif-enregistrer');
    await expect.poll(() => etat.posts.length).toBe(1);
    expect(etat.posts[0].cible).toBe(1350);
    expect(etat.posts[0].creneaux).toEqual([]);
  });

  test('livrable : cible et tolerance masquees, envoyees a null', async ({ page }) => {
    const etat = await simuler(page);
    await ouvrir(page);
    await page.click('#objectif-nouveau');
    await remplir(page, { nature: 'frequency', cible: '5', tolerance: '10' });
    await remplir(page, {
      phrase: 'SRMix US livré', nature: 'deliverable',
      debut: '01/01/2027', fin: '31/03/2027', projet: 'SRMix.US',
    });
    await expect(page.locator('#objectif-cible')).toBeHidden();
    await expect(page.locator('#objectif-tolerance')).toBeHidden();
    await page.click('#objectif-enregistrer');
    await expect.poll(() => etat.posts.length).toBe(1);
    expect(etat.posts[0].nature).toBe('deliverable');
    expect(etat.posts[0].cible).toBeNull();
    expect(etat.posts[0].tolerance).toBeNull();
  });

  test('erreurs 400 affichees, formulaire conserve', async ({ page }) => {
    const etat = await simuler(page, {
      reponseEcriture: { status: 400, json: { detail: { erreurs: [
        'La phrase de l\'objectif est vide.', 'La tolerance doit etre un entier entre 1 et 99 (%).',
      ] } } },
    });
    await ouvrir(page);
    await page.click('#objectif-nouveau');
    await remplir(page, {
      phrase: 'x', nature: 'frequency', cible: '3', tolerance: '0',
      debut: '01/01/2027', fin: '31/03/2027', projet: 'Perso.Grec',
    });
    await page.click('#objectif-enregistrer');
    await expect.poll(() => etat.posts.length).toBe(1);
    await expect(page.locator('#objectif-erreurs li')).toHaveCount(2);
    await expect(page.locator('#objectif-erreurs')).toContainText('tolerance');
    await expect(page.locator('#objectif-form')).toBeVisible();
    await expect(page.locator('#objectif-phrase')).toHaveValue('x');
  });

  test('erreur 502 affichee a l\'ecran', async ({ page }) => {
    const etat = await simuler(page, {
      reponseEcriture: { status: 502, json: { detail: 'Erreur Taskwarrior : import refuse' } },
    });
    await ouvrir(page);
    await page.click('#objectif-nouveau');
    await remplir(page, {
      phrase: 'Grec', nature: 'frequency', cible: '3', tolerance: '20',
      debut: '01/01/2027', fin: '31/03/2027', projet: 'Perso.Grec',
    });
    await page.click('#objectif-enregistrer');
    await expect.poll(() => etat.posts.length).toBe(1);
    await expect(page.locator('#objectif-erreurs')).toContainText('import refuse');
    await expect(page.locator('#objectif-form')).toBeVisible();
  });

  test('modifier : formulaire pre-rempli en heure locale, PUT sur l\'uuid', async ({ page }) => {
    const etat = await simuler(page, { goals: [GREC, ORIENTATION] });
    await ouvrir(page);
    await page.locator(`#objectifs-liste li[data-uuid="${G2}"] .objectif-modifier`).click();
    await expect(page.locator('#objectif-form')).toBeVisible();
    await expect(page.locator('#objectif-phrase')).toHaveValue("Séances d'orientation");
    await expect(page.locator('#objectif-nature')).toHaveValue('frequency');
    await expect(page.locator('#objectif-cible')).toHaveValue('8');
    await expect(page.locator('#objectif-tolerance')).toHaveValue('20');
    await expect(page.locator('#objectif-debut')).toHaveValue('01/01/2027');
    await expect(page.locator('#objectif-fin')).toHaveValue('31/03/2027');
    await expect(page.locator('#objectif-projet')).toHaveValue('Perso.Orientation');
    const ligne = page.locator('#objectif-creneaux .objectif-creneau');
    await expect(ligne).toHaveCount(1);
    await expect(ligne.locator('select.creneau-jour')).toHaveValue('sat');
    await expect(ligne.locator('input.creneau-debut')).toHaveValue('13:00');

    await page.fill('#objectif-cible', '10');
    await ligne.locator('.creneau-retirer').click();
    await page.click('#objectif-enregistrer');

    await expect.poll(() => etat.puts.length).toBe(1);
    expect(etat.posts).toHaveLength(0);
    expect(etat.puts[0].uuid).toBe(G2);
    expect(etat.puts[0].corps).toEqual({
      phrase: "Séances d'orientation", nature: 'frequency', cible: 10, tolerance: 20,
      debut: '20261231T230000Z', fin: '20270331T215959Z',
      projet: 'Perso.Orientation', creneaux: [], tags: ['perso'],
    });
  });

  test('modifier un objectif de temps : minutes affichees en heures', async ({ page }) => {
    await simuler(page);
    await ouvrir(page);
    await page.locator(`#objectifs-liste li[data-uuid="${G1}"] .objectif-modifier`).click();
    await expect(page.locator('#objectif-cible')).toHaveValue('22.5');
  });

  test('nouvel objectif apres une modification : formulaire vide, POST', async ({ page }) => {
    const etat = await simuler(page);
    await ouvrir(page);
    await page.locator(`#objectifs-liste li[data-uuid="${G1}"] .objectif-modifier`).click();
    await page.click('#objectif-annuler');
    await expect(page.locator('#objectif-form')).toBeHidden();
    await page.click('#objectif-nouveau');
    await expect(page.locator('#objectif-phrase')).toHaveValue('');
    await remplir(page, {
      phrase: 'Autre', nature: 'frequency', cible: '2', tolerance: '50',
      debut: '01/01/2027', fin: '31/03/2027', projet: 'Perso.Grec',
    });
    await page.click('#objectif-enregistrer');
    await expect.poll(() => etat.posts.length).toBe(1);
    expect(etat.puts).toHaveLength(0);
  });

  test('date tapee jj/mm/aaaa : 02/04/2027 est le 2 avril, pas le 4 fevrier', async ({ page }) => {
    const etat = await simuler(page);
    await ouvrir(page);
    await page.click('#objectif-nouveau');
    await remplir(page, {
      phrase: 'Grec', nature: 'frequency', cible: '2', tolerance: '50',
      debut: '01/01/2027', fin: '02/04/2027', projet: 'Perso.Grec',
    });
    await page.click('#objectif-enregistrer');
    await expect.poll(() => etat.posts.length).toBe(1);
    expect(etat.posts[0].fin).toBe('20270402T215959Z');  // 2 avril, 23:59:59 a Paris (CEST)
  });

  test('date impossible : erreur a l\'ecran, rien envoye', async ({ page }) => {
    const etat = await simuler(page);
    await ouvrir(page);
    await page.click('#objectif-nouveau');
    await remplir(page, {
      phrase: 'Grec', nature: 'frequency', cible: '2', tolerance: '50',
      debut: '01/01/2027', fin: '31/02/2027', projet: 'Perso.Grec',
    });
    await page.click('#objectif-enregistrer');
    await expect(page.locator('#objectif-erreurs li')).toHaveCount(1);
    await expect(page.locator('#objectif-erreurs li')).toContainText('jj/mm/aaaa');
    await expect(page.locator('#objectif-form')).toBeVisible();
    expect(etat.posts).toHaveLength(0);
  });

  test('calendrier : la date choisie remplit le champ texte', async ({ page }) => {
    await simuler(page);
    await ouvrir(page);
    await page.click('#objectif-nouveau');
    await expect(page.locator('#objectif-form .objectif-calendrier')).toHaveCount(2);
    await page.fill('#objectif-fin-calendrier', '2027-04-02');
    await expect(page.locator('#objectif-fin')).toHaveValue('02/04/2027');
    await page.fill('#objectif-debut-calendrier', '2027-01-01');
    await expect(page.locator('#objectif-debut')).toHaveValue('01/01/2027');
  });

  // Tags (2026-12-22) : un objectif appartient a un contexte par ses tags, comme une tache.
  // Saisie libre separee par espaces ou virgules, `+` initial tolere ; liste vide permise.
  test('tags : pre-remplis a la modification, saisis librement, envoyes en liste', async ({ page }) => {
    const etat = await simuler(page, { goals: [GREC, ORIENTATION] });
    await ouvrir(page);
    await page.locator(`#objectifs-liste li[data-uuid="${G2}"] .objectif-modifier`).click();
    await expect(page.locator('#objectif-tags')).toHaveValue('perso');
    await page.fill('#objectif-tags', '+perso, sport  +plein_air');
    await page.click('#objectif-enregistrer');
    await expect.poll(() => etat.puts.length).toBe(1);
    expect(etat.puts[0].corps.tags).toEqual(['perso', 'sport', 'plein_air']);
  });

  test('tags : nouvel objectif, champ vide au depart', async ({ page }) => {
    await simuler(page, { goals: [ORIENTATION] });
    await ouvrir(page);
    await page.locator(`#objectifs-liste li[data-uuid="${G2}"] .objectif-modifier`).click();
    await page.click('#objectif-annuler');
    await page.click('#objectif-nouveau');
    await expect(page.locator('#objectif-tags')).toHaveValue('');
  });

  test('tags affiches dans la liste', async ({ page }) => {
    await simuler(page, { goals: [ORIENTATION] });
    await ouvrir(page);
    await expect(page.locator(`#objectifs-liste li[data-uuid="${G2}"] .objectif-detail`)).toContainText('+perso');
  });
});
