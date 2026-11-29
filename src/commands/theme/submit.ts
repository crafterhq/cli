import Publish from '../publish';

/** Same as "crafter publish": submits a marketplace theme version for review */
export default class ThemeSubmit extends Publish {
    static description = 'Submit a new version of your marketplace theme for review (same as "crafter publish").';
    static examples = ['<%= config.bin %> theme submit --version 1.2.0 --watch'];
}
