import { parseCsv } from './csv';

describe('parseCsv', () => {
  it('reads plain rows with CRLF or LF', () => {
    expect(parseCsv('a,b\r\n1,2\n3,4')).toEqual([['a', 'b'], ['1', '2'], ['3', '4']]);
  });
  it('keeps commas, quotes and line breaks inside quoted fields', () => {
    expect(parseCsv('name,note\n"Adama, East","He said ""ok""\nnext line"\n')).toEqual([['name', 'note'], ['Adama, East', 'He said "ok"\nnext line']]);
  });
  it('drops a UTF-8 byte-order mark and keeps empty fields', () => {
    expect(parseCsv('﻿type,id,name\nUNION,,Lume Union')).toEqual([['type', 'id', 'name'], ['UNION', '', 'Lume Union']]);
  });
  it('reads Amharic text unchanged', () => {
    expect(parseCsv('name_am\nአዳማ ዩኒየን')).toEqual([['name_am'], ['አዳማ ዩኒየን']]);
  });
});
