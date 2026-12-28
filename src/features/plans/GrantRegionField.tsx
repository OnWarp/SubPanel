import { FormSelect } from '../../ui/Controls'
import { FormField } from '../../ui/FormField'

export function GrantRegionField({ regions, value, onChange, disabled }: {
  regions: string[]; value: string; onChange: (region: string) => void; disabled?: boolean
}) {
  if (!regions.length) return null
  return <FormField label="地区">{({ id }) =>
    <FormSelect id={id} value={value} disabled={disabled} onChange={event => onChange(event.currentTarget.value)}>
      <option value="">就近自动</option>
      {regions.map(region => <option key={region} value={region}>{region}</option>)}
    </FormSelect>}
  </FormField>
}
