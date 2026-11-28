import { storableJson, storableText } from './storable-json';

describe('storable json', () => {
  it('drops U+0000 from strings and keys, at any depth', () => {
    expect(storableText('a\u0000b')).toBe('ab');
    expect(
      storableJson({
        'na\u0000me': 'x\u0000',
        list: ['\u0000', { deep: 'y\u0000z' }],
        amount: 10,
        flag: true,
        empty: null,
      }),
    ).toEqual({
      name: 'x',
      list: ['', { deep: 'yz' }],
      amount: 10,
      flag: true,
      empty: null,
    });
  });

  it('stores an empty object for anything that is not an object', () => {
    expect(storableJson(undefined)).toEqual({});
    expect(storableJson('text')).toEqual({});
    expect(storableJson([1, 2])).toEqual({});
  });
});
