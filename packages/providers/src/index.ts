// @aurora/providers: fetch + parse + validate adapters. Each parser takes a verbatim RawResponse, so the
// same code serves live fetches and recorded fixtures. Every result is {ok, value, provenance} or
// {ok:false, reason, provenance}; nothing here invents a value.
export * from './result.ts';
export * from './http.ts';
export * from './swpc.ts';
export * from './gfz.ts';
export * from './openmeteo.ts';
