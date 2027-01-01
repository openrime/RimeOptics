import { expect, it } from 'vitest'
import { chromaticSettings, scientificJson, validateAnalysis, validateChromatic } from './science'
const taskId = '12345678-1234-1234-1234-123456789abc'
it('preserves null and independent validity axes', () => {
 expect(scientificJson('{"value":null,"physical":"BOUNDED","model":"OUT_OF_SCOPE","numerical":"UNCHECKED"}')).toEqual({value:null,physical:'BOUNDED',model:'OUT_OF_SCOPE',numerical:'UNCHECKED'})
 expect(()=>scientificJson('{"value":1e999}')).toThrow('Non-finite')
 expect(()=>scientificJson('['.repeat(50)+'0'+']'.repeat(50))).toThrow('structural')
})
it('accepts only registered bounded analysis options, never renderer paths', () => {
 expect(validateAnalysis({taskId,kind:'wavefront',monitor:'output',path:'SRC#0'}).path).toBe('SRC#0')
 expect(validateAnalysis({taskId,kind:'chromatic-aberration',monitor:'sensor'}).monitor).toBe('sensor')
 const ca = chromaticSettings({taskId,kind:'chromatic-aberration',monitor:'sensor',stop:'DOUBLET/STOP-stop'})
 expect(ca.wavelengths_nm).toEqual([486.13, 532, 587.56, 656.27])
 expect(ca.stop_surface_id).toBe('DOUBLET/STOP-stop')
 expect('coaxial_tolerance' in ca).toBe(false)
 const caRelaxed = chromaticSettings({
   taskId,
   kind: 'chromatic-aberration',
   monitor: 'sensor',
   chromatic: {
     wavelengths_nm: [486.13, 587.56, 656.27],
     reference_wavelength_nm: 587.56,
     fields: [{ field_id: 'axis', angle_deg: 0, azimuth_deg: 0 }],
     coaxial_tolerance: { lateral_mm: 0.5, tilt_rad: 0.02 },
   },
 })
 expect(caRelaxed.coaxial_tolerance).toEqual({ lateral_mm: 0.5, tilt_rad: 0.02 })
 expect(() => validateChromatic({ wavelengths_nm: [486.13, 587.56, 656.27], reference_wavelength_nm: 587.56, fields: [{ field_id: 'axis', angle_deg: 0, azimuth_deg: 0 }] })).not.toThrow()
 expect(() => validateChromatic({ wavelengths_nm: [486.13, 587.56, 656.27], reference_wavelength_nm: 587.56, fields: [{ field_id: 'axis', angle_deg: 0, azimuth_deg: 0 }], coaxial_tolerance: { lateral_mm: 0.5, tilt_rad: 0.02 } })).not.toThrow()
 for(const badCa of [
   { wavelengths_nm: [587.56], reference_wavelength_nm: 587.56, fields: [{ field_id: 'axis', angle_deg: 0, azimuth_deg: 0 }] },
   { wavelengths_nm: [656.27, 486.13], reference_wavelength_nm: 587.56, fields: [{ field_id: 'axis', angle_deg: 0, azimuth_deg: 0 }] },
   { wavelengths_nm: [486.13, 587.56], reference_wavelength_nm: 587.56, fields: [{ field_id: 'dup', angle_deg: 0, azimuth_deg: 0 }, { field_id: 'dup', angle_deg: 5, azimuth_deg: 0 }] },
   { wavelengths_nm: [486.13, 587.56], reference_wavelength_nm: 587.56, fields: [{ field_id: 'axis', angle_deg: 0, azimuth_deg: 0 }], coaxial_tolerance: { lateral_mm: 0, tilt_rad: 0.02 } },
   { wavelengths_nm: [486.13, 587.56], reference_wavelength_nm: 587.56, fields: [{ field_id: 'axis', angle_deg: 0, azimuth_deg: 0 }], coaxial_tolerance: { lateral_mm: 0.5, tilt_rad: 0.5 } },
   { wavelengths_nm: [486.13, 587.56], reference_wavelength_nm: 587.56, fields: [{ field_id: 'axis', angle_deg: 0, azimuth_deg: 0 }], coaxial_tolerance: { lateral_mm: 0.5, tilt_rad: 0.02, extra: 1 } },
   { wavelengths_nm: [486.13, 587.56], reference_wavelength_nm: 587.56, fields: [{ field_id: 'axis', angle_deg: 0, azimuth_deg: 0 }], extra: 'C:/path' },
 ]) expect(() => validateChromatic(badCa)).toThrow()
 for(const r of [{taskId,kind:'rays',run_dir:'C:/other'},{taskId,kind:'power-budget',samples:20},{taskId,kind:'sensor-imaging',monitor:'output',samples:1000},{taskId,kind:'wavefront'},{taskId,kind:'chromatic-aberration'},{taskId,kind:'chromatic-aberration',monitor:'sensor',crossing:1},{taskId,kind:'rays',crossing:NaN}]) expect(()=>validateAnalysis(r)).toThrow()
})
