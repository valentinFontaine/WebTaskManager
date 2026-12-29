// @ts-check
/**
 * Contrat : ajout rapide d'une tache depuis un telephone (retour d'usage du
 * 2026-12-29).
 *
 *   - la modale passe AU-DESSUS de la barre de nav (elle etait dessous :
 *     z-index 1000 contre 9999, en-tete cache) ;
 *   - un bouton `.task-editor-valider`, en haut a droite, enregistre comme
 *     « Sauvegarder », et reste visible quand on fait defiler le formulaire ;
 *   - un enregistrement refuse s'affiche dans la modale, un double appui ne
 *     cree qu'une tache ;
 *   - le champ Projet cherche en flou dans les projets existants
 *     (`.project-suggestion`), sans interdire un projet nouveau.
 *
 * Reseau entierement stubbe : aucune commande Taskwarrior.
 */
const { test, expect } = require('@playwright/test');

const PROJETS = ['Maison.Cuisine', 'NPD.MRE.CPQ', 'NPD.Orion', 'Perso', 'Perso.Grec'];
const PAGES = ['/accueil.html', '/index.html', '/kanban.html', '/calendar-planner.html', '/graphe.html'];

test.use({ viewport: { width: 390, height: 600 } });

async function installerMocks(page, reponseAjout) {
  const appels = { add: [], projets: 0 };
  await page.route('**/api/**', (r) => r.fulfill({
    json: { success: true, tasks: [], data: [], contexts: [], tags: [], columns: ['todo'] },
  }));
  await page.route('**/api/projects', (r) => {
    appels.projets++;
    r.fulfill({ json: { success: true, projects: PROJETS } });
  });
  await page.route('**/api/task/add', async (r) => {
    appels.add.push(r.request().postDataJSON());
    await new Promise((ok) => setTimeout(ok, 300)); // laisse la place au second appui
    await r.fulfill({
      json: reponseAjout || { success: true, task: { id: 1, uuid: 'n-1', description: 'x', tags: [] } },
    });
  });
  return appels;
}

async function ouvrirAjout(page, chemin) {
  await page.goto(chemin);
  await page.waitForLoadState('networkidle');
  await page.locator('#tw-add-area').click();
  const modale = page.locator('.task-editor-modal:visible');
  await expect(modale).toHaveCount(1);
  return modale;
}

/** Vrai si le centre de l'element est a l'ecran et que rien ne le recouvre. */
const atteignable = (locator) => locator.evaluate((el) => {
  const b = el.getBoundingClientRect();
  const dessus = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
  return !!dessus && el.contains(dessus);
});

for (const chemin of PAGES) {
  test(`${chemin} : en-tete visible, « Valider » en haut enregistre sans defiler`, async ({ page }) => {
    const appels = await installerMocks(page);
    const modale = await ouvrirAjout(page, chemin);
    const valider = modale.locator('.task-editor-valider');

    await expect.poll(() => atteignable(modale.locator('#task-editor-title')), 'titre recouvert').toBe(true);
    expect(await atteignable(modale.locator('.task-editor-close')), 'croix recouverte').toBe(true);
    await expect(valider).toHaveCount(1);
    expect(await atteignable(valider), 'bouton recouvert').toBe(true);
    const boite = await valider.boundingBox();
    expect(boite.y).toBeLessThan(80);
    expect(boite.x + boite.width / 2, 'a droite').toBeGreaterThan(195);

    // Le formulaire defile jusqu'en bas : le bouton du bas est accessible,
    // celui du haut n'a pas bouge.
    const defile = await modale.locator('.modal-content').evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      return el.scrollTop;
    });
    expect(defile, 'le test doit vraiment faire defiler').toBeGreaterThan(0);
    expect(await atteignable(modale.locator('#task-editor-save')), 'bouton du bas inaccessible').toBe(true);
    expect(await atteignable(valider), 'le bouton du haut a defile').toBe(true);

    await modale.locator('#task-editor-description').fill('Idee en vrac');
    await valider.click();
    await expect(modale).toHaveCount(0);
    expect(appels.add).toHaveLength(1);
    expect(appels.add[0].description).toBe('Idee en vrac');
  });
}

test('« Valider » sans description n\'envoie rien', async ({ page }) => {
  const appels = await installerMocks(page);
  const modale = await ouvrirAjout(page, '/kanban.html');
  await modale.locator('.task-editor-valider').click();
  await page.waitForTimeout(300);
  await expect(modale).toHaveCount(1);
  expect(appels.add).toHaveLength(0);
});

test('un double appui ne cree qu\'une tache', async ({ page }) => {
  const appels = await installerMocks(page);
  const modale = await ouvrirAjout(page, '/kanban.html');
  await modale.locator('#task-editor-description').fill('Une seule');
  await modale.locator('.task-editor-valider').evaluate((b) => { b.click(); b.click(); });
  await expect(modale).toHaveCount(0);
  expect(appels.add).toHaveLength(1);
});

test('un refus du serveur s\'affiche dans la modale, puis on peut reessayer', async ({ page }) => {
  const appels = await installerMocks(page, { success: false, error: 'Duree refusee' });
  const modale = await ouvrirAjout(page, '/kanban.html');
  await modale.locator('#task-editor-description').fill('Gardee');
  await modale.locator('.task-editor-valider').click();
  await expect(modale.locator('.task-editor-erreur')).toContainText('Duree refusee');
  expect(await atteignable(modale.locator('.task-editor-erreur'))).toBe(true);
  await expect(modale.locator('#task-editor-description')).toHaveValue('Gardee');
  await modale.locator('.task-editor-valider').click();
  await expect.poll(() => appels.add.length).toBe(2);
});

test.describe('champ Projet : recherche floue', () => {
  for (const chemin of PAGES) {
    test(`${chemin} : lettres eparses, choix au doigt`, async ({ page }) => {
      const appels = await installerMocks(page);
      const modale = await ouvrirAjout(page, chemin);
      const champ = modale.locator('#task-editor-project');
      await champ.pressSequentially('mrcp');
      await expect(modale.locator('.project-suggestion')).toHaveText(['NPD.MRE.CPQ']);
      await modale.locator('.project-suggestion').click();
      await expect(champ).toHaveValue('NPD.MRE.CPQ');
      await expect(modale.locator('.project-suggestions')).toBeHidden();

      await modale.locator('#task-editor-description').fill('Rangee');
      await modale.locator('.task-editor-valider').click();
      await expect.poll(() => appels.add.length).toBe(1);
      expect(appels.add[0].project).toBe('NPD.MRE.CPQ');
      expect(appels.projets, 'liste demandee une seule fois').toBe(1);
    });
  }

  test('Entree prend la proposition active sans enregistrer ; fleches et Echap', async ({ page }) => {
    const appels = await installerMocks(page);
    const modale = await ouvrirAjout(page, '/kanban.html');
    await modale.locator('#task-editor-description').fill('Clavier');
    const champ = modale.locator('#task-editor-project');
    await champ.pressSequentially('npd');
    await expect(modale.locator('.project-suggestion')).toHaveText(['NPD.MRE.CPQ', 'NPD.Orion']);
    await expect(modale.locator('.project-suggestion--active')).toHaveText('NPD.MRE.CPQ');
    await champ.press('ArrowDown');
    await champ.press('Enter');
    await expect(champ).toHaveValue('NPD.Orion');
    expect(appels.add).toHaveLength(0);

    await champ.fill('gr');
    await expect(modale.locator('.project-suggestion')).toHaveText(['Perso.Grec']);
    await champ.press('Escape');
    await expect(modale.locator('.project-suggestions')).toBeHidden();
    await expect(modale, 'Echap ferme la liste, pas la modale').toHaveCount(1);

    await champ.press('Enter'); // liste fermee : Entree enregistre le texte tel quel
    await expect.poll(() => appels.add.length).toBe(1);
    expect(appels.add[0].project).toBe('gr');
  });

  test('un projet nouveau, ou deja exact, est garde tel que tape', async ({ page }) => {
    const appels = await installerMocks(page);
    const modale = await ouvrirAjout(page, '/kanban.html');
    await modale.locator('#task-editor-description').fill('Nouveau');
    const champ = modale.locator('#task-editor-project');

    // « Perso » existe : Perso.Grec est propose, mais pas choisi d'office.
    await champ.fill('Perso');
    await expect(modale.locator('.project-suggestion')).toHaveText(['Perso.Grec']);
    await expect(modale.locator('.project-suggestion--active')).toHaveCount(0);

    // « Maison » n'existe pas (Maison.Cuisine si) : Valider garde « Maison ».
    await champ.fill('Maison');
    await expect(modale.locator('.project-suggestion')).toHaveText(['Maison.Cuisine']);
    await modale.locator('.task-editor-valider').click();
    await expect.poll(() => appels.add.length).toBe(1);
    expect(appels.add[0].project).toBe('Maison');
  });
});
