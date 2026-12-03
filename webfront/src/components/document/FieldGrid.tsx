import { fmtAmt, num } from '../../utils/format';
import type { FieldDef } from '../../constants/fields';
import DateInput, { toIsoDate } from '../common/DateInput';

<<<<<<< HEAD
/* Renders a grid of header fields. `numeric` switches to the
=======
/* Renders a grid of header fields (text, select, checkbox or date). `numeric` switches to the
>>>>>>> develop-mgt
   0,000.## amount formatting used by the totals blocks (raw on focus). */


export default function FieldGrid({
  fields,
  values,
  posted,
  numeric,
  required,
  readOnlyField,
  onEdit,
}: {
  fields: FieldDef[];
  values: Record<string, any>;
  posted?: boolean;
  numeric?: boolean;
  required?: string[]; // keys shown with a required (*) marker
  readOnlyField?: string;
  onEdit: (key: string, value: string) => void;
}) {
  return (
    <div className="grid">
      {fields.map((f) => {
        const [k, label, type, opts] = f;
        const raw = values[k];
        const isReq = required?.includes(k);
        return (
          <div className="f" key={k}>
            <label>
              {label}
              {isReq && <span style={{ color: 'var(--danger, #e5484d)', marginLeft: 4 }}>*</span>}
            </label>
            {type === 'select' ? (
              <select
                disabled={posted}
                value={raw == null ? '' : String(raw)}
                onChange={(e) => onEdit(k, e.target.value)}
              >
                {(opts as [string, string][]).map(([v, t]) => (
                  <option key={v} value={v}>
                    {t}
                  </option>
                ))}
              </select>
            ) : type === 'checkbox' ? (
              <div style={{ display: 'flex', alignItems: 'center', minHeight: 43 }}>
                <input
                  type="checkbox"
                  disabled={posted}
                  checked={raw === 'X' || raw === true || raw === 'true'}
                  onChange={(e) => onEdit(k, e.target.checked ? 'X' : '')}
                  style={{ width: 18, height: 18, accentColor: 'var(--brand)', cursor: posted ? 'default' : 'pointer' }}
                />
              </div>
            ) : type === 'date' ? (
<<<<<<< HEAD
              <div className="field-date">
                <input
                  type="text"
                  aria-label={label}
                  value={String(raw ?? '')}
                  readOnly={posted || k === readOnlyField}
                  onChange={(e) => onEdit(k, e.currentTarget.value)}
                />
                {!posted && k !== readOnlyField && (
                  <span className="field-date-picker">
                    <i className="fa-regular fa-calendar" aria-hidden="true" />
                    <input
                      type="date"
                      aria-label={`Choose ${label}`}
                      title={`Choose ${label}`}
                      value={String(raw ?? '').trim().slice(0, 10)}
                      onClick={(e) => {
                        if (!e.currentTarget.showPicker) return;
                        e.preventDefault();
                        e.currentTarget.showPicker();
                      }}
                      onChange={(e) => onEdit(k, e.currentTarget.value)}
                    />
                  </span>
                )}
              </div>
=======
              // The app's one date field: shown dd/MM/yyyy in English, stored/sent as YYYY-MM-DD.
              <>
                <DateInput value={raw == null ? '' : String(raw)} disabled={posted} onChange={(v) => onEdit(k, v)} ariaLabel={label} />
                {toIsoDate(raw) === null && (
                  <small className="hint">Read from document: "{String(raw)}" — pick the date</small>
                )}
              </>
>>>>>>> develop-mgt
            ) : numeric ? (
              <input
                type="text"
                defaultValue={fmtAmt(raw)}
                readOnly={posted}
                onFocus={(e) => (e.target.value = String(num(e.target.value)))}
                onBlur={(e) => (e.target.value = fmtAmt(e.target.value))}
                onInput={(e) => onEdit(k, (e.target as HTMLInputElement).value)}
              />
            ) : (
              <input
                type="text"
                value={raw == null ? '' : String(raw)}
                readOnly={posted || k === readOnlyField}
                onChange={(e) => onEdit(k, e.target.value)}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
