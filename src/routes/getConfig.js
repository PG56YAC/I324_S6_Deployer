// Renvoie l'environnement et la version de l'application (affichés en haut de la page)
module.exports = (req, res) => {
    res.send({
        environnement: process.env.ENVIRONNEMENT || 'développement',
        version: process.env.VERSION || 'locale',
    });
};
