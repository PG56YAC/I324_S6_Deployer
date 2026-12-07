const getConfig = require('../../src/routes/getConfig');

afterEach(() => {
    delete process.env.ENVIRONNEMENT;
    delete process.env.VERSION;
});

test('sans réglage : développement, version locale', () => {
    const res = { send: jest.fn() };
    getConfig({}, res);
    expect(res.send.mock.calls[0][0]).toEqual({ environnement: 'développement', version: 'locale' });
});

test('lit ENVIRONNEMENT et VERSION', () => {
    process.env.ENVIRONNEMENT = 'acceptation';
    process.env.VERSION = 'a1b2c3d4';
    const res = { send: jest.fn() };
    getConfig({}, res);
    expect(res.send.mock.calls[0][0]).toEqual({ environnement: 'acceptation', version: 'a1b2c3d4' });
});
