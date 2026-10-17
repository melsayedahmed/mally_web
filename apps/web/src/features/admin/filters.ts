/** Users-list filters a link may open the list with (?status=suspended, ?activity=active, ?role=admin); anything else is ignored. */
export interface UrlUserFilters {
  role: '' | 'user' | 'admin';
  status: '' | 'active' | 'suspended';
  activity: '' | 'active' | 'inactive';
}

export function filtersFromUrl(params: URLSearchParams): UrlUserFilters {
  const pick = <T extends string>(key: string, allowed: readonly T[]): T | '' => {
    const v = params.get(key);
    return allowed.includes(v as T) ? (v as T) : '';
  };
  return { role: pick('role', ['user', 'admin']), status: pick('status', ['active', 'suspended']), activity: pick('activity', ['active', 'inactive']) };
}
