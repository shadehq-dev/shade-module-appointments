// The site part, compiled with the site (SHADE's @shadestack/astro fetches it from SHADE before every build): the
// booking block's and the staff block's components and their definitions.
import Booking from './Booking.astro'
import Staff from './Staff.astro'
import { bookingBlock } from '../shared/block'
import { staffBlock } from '../shared/staff-block'

export const components = {
  'appointments.booking': Booking,
  'appointments.staff': Staff
}

export const blocks = [bookingBlock, staffBlock]
